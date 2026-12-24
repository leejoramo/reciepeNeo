/**
 * @file Typed application configuration loader with optional APP_PREFIX normalization.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'

/**
 * Validated runtime configuration for recipeNeo.
 */
export interface AppConfig {
  port: number
  appEnv: 'development' | 'production' | 'testing'
  logLevel: string
  /** Normalized base path prefix (e.g. '' or '/recipeNeo', never trailing slash). */
  prefix: string
  /** Root directory of the unified `/content` Git repository. */
  contentDir: string
  /** Directory containing recipe bundles (defaults to `<contentDir>/recipes`). */
  recipesDir: string
  sqliteDbPath: string
  authEnabled: boolean
  sessionSecret: string
  oidcEnabled: boolean
  oidcProviderName: string
  oidcIssuerUrl: string
  oidcClientId: string
  oidcClientSecret: string
  oidcRedirectUri: string
  oidcScopes: string
  gitEnabled: boolean
  gitUserName: string
  gitUserEmail: string
  imageQuality: number
  maxImageWidth: number
  maxImageHeight: number
  maxUploadBytes: number
  recipesPerPage: number
  searchMinLength: number
  /** Maximum days since last interactive login before RSS/Atom feeds return a re-auth notice (0 = disabled). */
  feedMaxInactiveDays: number
  /** Optional dev-only shared token authenticating `scripts/editor-bridge.py`. */
  devBridgeToken: string
  /** Optional direct host editor binary (`'zed'`, `'code'`, `'cursor'`) for native non-container dev. */
  devBridgeDirectEditor: string
  allowedImageExtensions: ReadonlySet<string>
  computerName: string
}

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5003),
  APP_ENV: z.enum(['development', 'production', 'testing']).default('development'),
  LOG_LEVEL: z.string().default('INFO'),
  APP_PREFIX: z.string().default(''),
  CONTENT_DIR: z.string().optional(),
  RECIPES_DIR: z.string().optional(),
  SQLITE_DB_PATH: z.string().optional(),
  AUTH_ENABLED: z.string().default('true'),
  SESSION_SECRET: z.string().default('dev-secret-change-in-production'),
  OIDC_PROVIDER_NAME: z.string().default('SSO'),
  OIDC_ISSUER_URL: z.string().default(''),
  OIDC_CLIENT_ID: z.string().default(''),
  OIDC_CLIENT_SECRET: z.string().default(''),
  OIDC_REDIRECT_URI: z.string().default(''),
  OIDC_SCOPES: z.string().default('openid email profile'),
  GIT_ENABLED: z.string().default('true'),
  GIT_USER_NAME: z.string().default('recipeNeo'),
  GIT_USER_EMAIL: z.string().default('recipeneo@localhost'),
  IMAGE_QUALITY: z.coerce.number().int().min(1).max(100).default(85),
  MAX_IMAGE_WIDTH: z.coerce.number().int().positive().default(1920),
  MAX_IMAGE_HEIGHT: z.coerce.number().int().positive().default(1080),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(16 * 1024 * 1024),
  RECIPES_PER_PAGE: z.coerce.number().int().positive().default(12),
  SEARCH_MIN_LENGTH: z.coerce.number().int().positive().default(2),
  FEED_MAX_INACTIVE_DAYS: z.coerce.number().int().min(0).default(30),
  DEV_BRIDGE_TOKEN: z.string().default(''),
  DEV_BRIDGE_DIRECT_EDITOR: z.string().default(''),
})

/**
 * Normalizes an optional URL base path prefix.
 * Returns '' for empty or '/', or '/segment' with leading slash and no trailing slash.
 *
 * @param raw - Raw prefix value from APP_PREFIX
 * @returns Normalized prefix string
 */
export function normalizePrefix(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed === '/') {
    return ''
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

/**
 * Parses a boolean environment variable string.
 *
 * @param value - Raw string value
 * @returns True if value is 'true' or '1' (case-insensitive)
 */
function parseBool(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized === 'true' || normalized === '1'
}

const APP_ROOT = path.resolve(import.meta.dir, '..')

const CONFIG_ENV_KEYS = [
  'PORT',
  'APP_ENV',
  'LOG_LEVEL',
  'APP_PREFIX',
  'CONTENT_DIR',
  'RECIPES_DIR',
  'SQLITE_DB_PATH',
  'AUTH_ENABLED',
  'SESSION_SECRET',
  'OIDC_PROVIDER_NAME',
  'OIDC_ISSUER_URL',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'OIDC_REDIRECT_URI',
  'OIDC_SCOPES',
  'GIT_ENABLED',
  'GIT_USER_NAME',
  'GIT_USER_EMAIL',
  'IMAGE_QUALITY',
  'MAX_IMAGE_WIDTH',
  'MAX_IMAGE_HEIGHT',
  'MAX_UPLOAD_BYTES',
  'RECIPES_PER_PAGE',
  'SEARCH_MIN_LENGTH',
  'FEED_MAX_INACTIVE_DAYS',
  'DEV_BRIDGE_TOKEN',
  'DEV_BRIDGE_DIRECT_EDITOR',
  'HOST_HOSTNAME',
] as const

let cachedFingerprint: string | null = null
let cachedConfig: AppConfig | null = null

/**
 * Clears the memoized `AppConfig` instance (primarily for unit tests).
 */
export function resetConfigCache(): void {
  cachedFingerprint = null
  cachedConfig = null
}

function buildEnvFingerprint(env: Record<string, string | undefined>): string {
  let out = ''
  for (const key of CONFIG_ENV_KEYS) {
    out += `${key}=${env[key] ?? ''}\0`
  }
  return out
}

/**
 * Reads and validates the current application configuration from `process.env`.
 * Memoizes the validated `AppConfig` for `process.env` until any tracked env var changes.
 *
 * @param env - Optional environment record override (primarily for unit tests)
 * @returns Validated AppConfig object
 */
export function getConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const isDefaultEnv = env === process.env
  const fingerprint = isDefaultEnv ? buildEnvFingerprint(env) : null
  if (isDefaultEnv && cachedConfig && cachedFingerprint === fingerprint) {
    return cachedConfig
  }

  const parsed = envSchema.parse(env)
  const appEnv = parsed.APP_ENV

  if (
    appEnv === 'production' &&
    (!parsed.SESSION_SECRET || parsed.SESSION_SECRET === 'dev-secret-change-in-production')
  ) {
    throw new Error('SESSION_SECRET must be set to a strong value in production.')
  }

  const authEnabled = parseBool(parsed.AUTH_ENABLED)
  if (appEnv === 'production' && !authEnabled) {
    throw new Error('AUTH_ENABLED must be true in production.')
  }

  const defaultContentDir = path.resolve(APP_ROOT, '..', 'content')
  const contentDir = parsed.CONTENT_DIR
    ? path.resolve(APP_ROOT, parsed.CONTENT_DIR)
    : defaultContentDir
  const defaultRecipesDir = path.join(contentDir, 'recipes')
  const defaultSqlitePath = path.resolve(APP_ROOT, 'data', 'recipeserver.sqlite')

  const oidcIssuerUrl = parsed.OIDC_ISSUER_URL.trim().replace(/\/+$/, '')
  const oidcClientId = parsed.OIDC_CLIENT_ID.trim()
  const oidcEnabled = Boolean(oidcIssuerUrl && oidcClientId)

  const explicitRecipesDir = parsed.RECIPES_DIR
    ? path.resolve(APP_ROOT, parsed.RECIPES_DIR)
    : null
  const recipesDir =
    explicitRecipesDir && (fs.existsSync(explicitRecipesDir) || !fs.existsSync(defaultRecipesDir))
      ? explicitRecipesDir
      : defaultRecipesDir

  const result: AppConfig = {
    port: parsed.PORT,
    appEnv,
    logLevel: parsed.LOG_LEVEL.toUpperCase(),
    prefix: normalizePrefix(parsed.APP_PREFIX),
    contentDir,
    recipesDir,
    sqliteDbPath: parsed.SQLITE_DB_PATH
      ? parsed.SQLITE_DB_PATH === ':memory:'
        ? ':memory:'
        : path.resolve(APP_ROOT, parsed.SQLITE_DB_PATH)
      : defaultSqlitePath,
    authEnabled,
    sessionSecret: parsed.SESSION_SECRET,
    oidcEnabled,
    oidcProviderName: parsed.OIDC_PROVIDER_NAME.trim() || 'SSO',
    oidcIssuerUrl,
    oidcClientId,
    oidcClientSecret: parsed.OIDC_CLIENT_SECRET.trim(),
    oidcRedirectUri: parsed.OIDC_REDIRECT_URI.trim(),
    oidcScopes: parsed.OIDC_SCOPES.trim() || 'openid email profile',
    gitEnabled: appEnv === 'testing' ? false : parseBool(parsed.GIT_ENABLED),
    gitUserName: parsed.GIT_USER_NAME,
    gitUserEmail: parsed.GIT_USER_EMAIL,
    imageQuality: parsed.IMAGE_QUALITY,
    maxImageWidth: parsed.MAX_IMAGE_WIDTH,
    maxImageHeight: parsed.MAX_IMAGE_HEIGHT,
    maxUploadBytes: parsed.MAX_UPLOAD_BYTES,
    recipesPerPage: parsed.RECIPES_PER_PAGE,
    searchMinLength: parsed.SEARCH_MIN_LENGTH,
    feedMaxInactiveDays: parsed.FEED_MAX_INACTIVE_DAYS,
    devBridgeToken: parsed.DEV_BRIDGE_TOKEN.trim(),
    devBridgeDirectEditor: parsed.DEV_BRIDGE_DIRECT_EDITOR.trim(),
    allowedImageExtensions: new Set(['png', 'jpg', 'jpeg', 'webp']),
    computerName: env.HOST_HOSTNAME || os.hostname(),
  }

  if (isDefaultEnv) {
    cachedFingerprint = fingerprint
    cachedConfig = result
  }
  return result
}

/**
 * Builds a base-path-aware URL by prepending the configured prefix.
 *
 * @param targetPath - Relative or root-relative path (e.g. '/recipes')
 * @param prefix - Optional explicit prefix (defaults to current config prefix)
 * @returns Prefixed URL path
 */
export function buildAppUrl(targetPath: string, prefix?: string): string {
  const activePrefix = prefix !== undefined ? normalizePrefix(prefix) : getConfig().prefix
  if (targetPath.startsWith('http://') || targetPath.startsWith('https://')) {
    return targetPath
  }
  const normalizedTarget = targetPath.startsWith('/') ? targetPath : `/${targetPath}`
  if (!activePrefix) {
    return normalizedTarget
  }
  // Idempotency guard: never double-prepend activePrefix if already prefixed
  if (
    normalizedTarget === activePrefix ||
    normalizedTarget.startsWith(`${activePrefix}/`) ||
    normalizedTarget.startsWith(`${activePrefix}?`) ||
    normalizedTarget.startsWith(`${activePrefix}#`)
  ) {
    return normalizedTarget
  }
  if (normalizedTarget === '/') {
    return `${activePrefix}/`
  }
  return `${activePrefix}${normalizedTarget}`
}
