/**
 * @file Single `recipeNeo` host adapter for the portable `devtools/core/` toolkit.
 *
 * Isolates all `recipeNeo`-specific configuration (prefix `'rs'`, paths, RBAC checks,
 * schema layout, Blades noise patterns, and Elysia route mounting) in one file so
 * `app/src/devtools/core/` stays 100% portable for `formMakerNeo` and future projects.
 */

import path from 'node:path'
import { Elysia } from 'elysia'
import { getConfig } from '@/config'
import { type AuthUser, userHasPermission } from '@/guards/auth'
import {
  type A11yAuditPaths,
  type DevtoolsClientRuntimeConfig,
  type EditorBridgeConfig,
  type PageBodyClassConfig,
  type PageBodyClassInput,
  type PugSourcePluginConfig,
  serializeClientRuntimeConfig,
  type SmartCssSelectorConfig,
} from './core/config'
import { computePageBodyClasses } from './core/rendering/pageBodyClasses'
import {
  createPugSourcePlugin,
  isPugComponentClassEnabled,
} from './core/rendering/pugSourcePlugin'
import {
  handleBridgeOpen,
  handleBridgePoll,
  handleBridgeStatus,
  handleBridgeStream,
} from './core/server/editorBridgeHandlers'

/** Absolute repository root (`recipeNeo/`). */
export const REPO_ROOT = path.resolve(import.meta.dir, '../../..')

/** Application root (`recipeNeo/app/`). */
export const APP_ROOT = path.resolve(import.meta.dir, '../..')

/** Canonical paths for generated A11y reports and git-tracked baselines. */
export const RECIPE_NEO_A11Y_PATHS: A11yAuditPaths = {
  reportsDir: path.join(APP_ROOT, 'tests', 'reports', 'a11y'),
  baselineDir: path.join(APP_ROOT, 'tests', 'a11y'),
}

/** Smart CSS selector configuration tailored to `recipeNeo` + Blades CSS. */
export const RECIPE_NEO_SELECTOR_CONFIG: SmartCssSelectorConfig = {
  componentClassPrefix: 'rs-',
  appBodyClass: 'recipeNeo',
  noiseClassPatterns: [
    '^(?:container|grid|flex|gap|mt|mb|ml|mr|mx|my|pt|pb|pl|pr|px|py|p|m)(?:-.+)?$',
    '^(?:is-active|is-open|is-danger|is-urgent|no-print|sr-only|outline|secondary|contrast)$',
  ],
  extraNoiseClasses: ['chip', 'icon'],
  preferredAttrs: ['name', 'data-field', 'data-action', 'data-picker-action', 'role'],
  structuralRootIds: [
    'main-content',
    'global-search-dialog',
    'mobile-nav-dialog',
    'recipe-editor-form',
  ],
}

const VALID_MODES = new Set(['new', 'edit', 'view', 'print'])

/** Body class configuration tailored to `recipeNeo` routes and content sections. */
export const RECIPE_NEO_BODY_CLASS_CONFIG: PageBodyClassConfig = {
  appClass: 'recipeNeo',
  classifyPath: (segments, input) => {
    const out: string[] = []
    if (segments.length === 0) {
      out.push('page-home')
      return out
    }
    const first = segments[0].toLowerCase()
    if (
      first === 'admin' ||
      first === 'inventory' ||
      first === 'tasks' ||
      first === 'notifications' ||
      first === 'confirmations' ||
      first === 'profile' ||
      first === 'stats' ||
      first === 'validate-all' ||
      first === 'login'
    ) {
      out.push(`page-${first}`)
      if (segments.length >= 2) {
        const sub = segments
          .slice(1)
          .filter((s) => !/^\d+$/.test(s))
          .join('-')
        if (sub) {
          out.push(`${first}-${sub}`)
        }
      }
      return out
    }

    if (first === 'api' && segments[1] === 'docs') {
      out.push('page-api-docs')
      return out
    }

    // Content sections (recipes, blog, policies, operating, maintenance, custom)
    out.push(`section-${first}`)
    const lastSeg = segments[segments.length - 1]?.toLowerCase() || ''
    const actionMode =
      typeof input.context?.action === 'string' ? input.context.action.toLowerCase() : ''
    if (VALID_MODES.has(actionMode)) {
      out.push(`mode-${actionMode}`)
    } else if (VALID_MODES.has(lastSeg)) {
      out.push(`mode-${lastSeg}`)
    } else if (segments.length >= 3) {
      out.push('mode-view')
    } else {
      out.push('page-browse')
    }

    if (typeof input.context?.contentTypeId === 'string' && input.context.contentTypeId) {
      out.push(`type-${input.context.contentTypeId}`)
    }
    return out
  },
}

/**
 * Returns the active Pug source plugin configuration for `recipeNeo`.
 *
 * @returns `PugSourcePluginConfig` reflecting current `APP_ENV` and `DISABLE_PUG_SOURCE_ANNOTATIONS`
 */
export function getRecipeNeoPugPluginConfig(): PugSourcePluginConfig {
  const config = getConfig()
  return {
    repoRoot: REPO_ROOT,
    classPrefix: 'rs',
    includeComponentClasses: isPugComponentClassEnabled(),
    includeDevDataSrc: config.appEnv === 'development',
    stripPathPrefix: 'app/src/',
    widgetDirPrefix: 'templates/fields/',
    keyComponentClasses: [
      'recipe-card',
      'inventory-card',
      'tasks-card',
      'comment-card',
      'flash-banner',
      'editorial-bar',
      'site-header',
      'site-footer',
    ],
  }
}

/**
 * Creates the configured PugJS AST plugin for `recipeNeo`.
 *
 * @returns PugJS plugin object implementing `postLoad`
 */
export function createRecipeNeoPugPlugin() {
  return createPugSourcePlugin(getRecipeNeoPugPluginConfig())
}

/**
 * Computes semantic `<body>` classes for a `recipeNeo` page render.
 *
 * @param input - Request path, status code, print flag, and optional template locals
 * @returns Space-delimited CSS class string
 */
export function computeRecipeNeoBodyClasses(input: PageBodyClassInput): string {
  return computePageBodyClasses(input, RECIPE_NEO_BODY_CLASS_CONFIG)
}

/**
 * Builds the serialized runtime config JSON island for authorized users (Super User or dev mode).
 * Returns `null` for non-privileged visitors in production so zero devtools bytes are emitted.
 *
 * @param user - Authenticated principal (or null)
 * @returns Runtime config object and escaped JSON string, or null
 */
export function getRecipeNeoClientRuntimeConfig(
  user: AuthUser | null | undefined,
): { config: DevtoolsClientRuntimeConfig; json: string } | null {
  const appConfig = getConfig()
  const isDev = appConfig.appEnv === 'development'
  const canUseA11y = userHasPermission(user, 'system:health')
  const devEnabled = isDev && (canUseA11y || !appConfig.authEnabled)
  const a11yEnabled = canUseA11y

  if (!devEnabled && !a11yEnabled) {
    return null
  }

  const runtimeCfg: DevtoolsClientRuntimeConfig = {
    appName: 'recipeNeo',
    storagePrefix: 'rs_dt',
    assetsPrefix: '/static',
    baseUrlMetaName: 'app-base-path',
    csrfMetaName: 'csrf-token',
    devEnabled,
    a11yEnabled,
    bridgeEndpoint: '/api/dev/editor-bridge',
    bridgeHelpCommand: './scripts/editor-bridge.py --from-env',
    themeStorageKey: 'rs_theme',
    themeDefault: 'neo',
    selector: RECIPE_NEO_SELECTOR_CONFIG,
  }

  return { config: runtimeCfg, json: serializeClientRuntimeConfig(runtimeCfg) }
}

/**
 * Returns the `EditorBridgeConfig` wired to `recipeNeo`'s environment & schema layout.
 *
 * @returns `EditorBridgeConfig`
 */
export function getRecipeNeoBridgeConfig(): EditorBridgeConfig {
  return {
    repoRoot: REPO_ROOT,
    schemaFieldsKey: 'fields',
    isDev: () => getConfig().appEnv === 'development',
    directEditorCmd: getConfig().devBridgeDirectEditor || undefined,
    bridgeHelpCommand: './scripts/editor-bridge.py --from-env',
  }
}

/**
 * Creates the thin Elysia router mounting `/api/dev/editor-bridge/*` strictly in development.
 *
 * @returns Elysia router plugin
 */
export function createRecipeNeoEditorBridgeRoutes() {
  const bridgeConfig = getRecipeNeoBridgeConfig()

  const ensureBridgeAuth = (ctx: {
    user?: AuthUser | null
    set: { status?: number | string }
  }): { error: string } | undefined => {
    const appCfg = getConfig()
    if (appCfg.appEnv !== 'development') {
      ctx.set.status = 404
      return { error: 'Not Found' }
    }
    const user = ctx.user
    if (!user) {
      ctx.set.status = 401
      return { error: 'Authentication required' }
    }
    if (!userHasPermission(user, 'system:health') && user.username !== 'dev-bridge') {
      ctx.set.status = 403
      return { error: 'Forbidden' }
    }
    return undefined
  }

  return new Elysia({ prefix: '/api/dev/editor-bridge' })
    .get('/status', (ctx) => {
      const denied = ensureBridgeAuth(ctx as { user?: AuthUser | null; set: { status?: number | string } })
      if (denied) {
        return denied
      }
      return handleBridgeStatus(bridgeConfig)
    })
    .post('/open', (ctx) => {
      const denied = ensureBridgeAuth(ctx as { user?: AuthUser | null; set: { status?: number | string } })
      if (denied) {
        return denied
      }
      const user = (ctx as { user?: AuthUser | null }).user
      return handleBridgeOpen(ctx.body, user?.username || 'developer', bridgeConfig)
    })
    .get('/poll', (ctx) => {
      const denied = ensureBridgeAuth(ctx as { user?: AuthUser | null; set: { status?: number | string } })
      if (denied) {
        return denied
      }
      const since = typeof ctx.query.since === 'string' ? ctx.query.since : undefined
      return handleBridgePoll(since, bridgeConfig)
    })
    .get('/stream', (ctx) => {
      const denied = ensureBridgeAuth(ctx as { user?: AuthUser | null; set: { status?: number | string } })
      if (denied) {
        return denied
      }
      return handleBridgeStream(ctx.request, bridgeConfig)
    })
}
