/**
 * @file PugJS view compiler, per-request CSP nonce generator, and Elysia `pugPlugin`.
 * Injects `nonce`, `csrfToken`, `basePath`, `url(path)`, `user`, `hasPermission`,
 * and Mountain Time helpers into every rendered template.
 */

import { randomBytes } from 'node:crypto'
import path from 'node:path'
import type { AnyElysia } from 'elysia'
import pug from 'pug'
import { buildAppUrl, getConfig } from '@/config'
import { listSections } from '@/content/sectionRegistry'
import { listSystemAreas } from '@/content/systemAreas'
import {
  computeRecipeNeoBodyClasses,
  createRecipeNeoPugPlugin,
  getRecipeNeoClientRuntimeConfig,
  getRecipeNeoPugPluginConfig,
} from '@/devtools/recipeNeoAdapter'
import { type AuthUser, type Permission, userHasPermissionForScope } from '@/guards/auth'
import { getUnreadCounts } from '@/modules/notifications/notificationService'
import { getTasksBadgeCount } from '@/modules/tasks/workItemService'
import { consumeFlash } from '@/utils/flash'
import { formatMountainDate, formatMountainDateTime, formatMountainTime } from '@/utils/timeZone'

const SRC_DIR = path.resolve(import.meta.dir, '..')
const VIEWS_DIR = path.join(SRC_DIR, 'views')
const ASSET_VERSION = String(Date.now())

const compiledCache = new Map<string, pug.compileTemplate>()

/**
 * Clears the in-memory compiled Pug template cache (useful when tests toggle annotation flags).
 */
export function clearPugCompileCache(): void {
  compiledCache.clear()
}

/**
 * Generates a cryptographically strong Base64 CSP nonce for a single HTTP request.
 *
 * @returns Base64 nonce string
 */
export function generateCspNonce(): string {
  return randomBytes(16).toString('base64')
}

/**
 * Compiles and renders a Pug template located under `src/views/` (or an absolute path).
 * Caches compiled templates outside development mode.
 *
 * @param templatePath - Relative view name (e.g. 'index.pug') or absolute path
 * @param locals - Template variables
 * @returns Rendered HTML string
 */
export function renderPug(templatePath: string, locals: Record<string, unknown> = {}): string {
  const config = getConfig()
  const resolved = path.isAbsolute(templatePath)
    ? templatePath
    : path.join(VIEWS_DIR, templatePath.endsWith('.pug') ? templatePath : `${templatePath}.pug`)

  const pluginCfg = getRecipeNeoPugPluginConfig()
  const cacheKey = `${resolved}::cls=${pluginCfg.includeComponentClasses ? 1 : 0}::src=${pluginCfg.includeDevDataSrc ? 1 : 0}`
  let templateFn = config.appEnv === 'development' ? undefined : compiledCache.get(cacheKey)
  if (!templateFn) {
    templateFn = pug.compileFile(resolved, {
      basedir: SRC_DIR,
      cache: config.appEnv !== 'development',
      plugins: [createRecipeNeoPugPlugin()],
    } as pug.Options)
    if (config.appEnv !== 'development') {
      compiledCache.set(cacheKey, templateFn)
    }
  }

  const basePath = config.prefix
  const pageScripts = new Set<string>(
    Array.isArray(locals.pageScripts) ? (locals.pageScripts as string[]) : [],
  )
  const useScript = (scriptPath: string): void => {
    if (typeof scriptPath === 'string' && scriptPath.trim()) {
      pageScripts.add(scriptPath.trim())
    }
  }
  const getPageScripts = (): string[] => Array.from(pageScripts)

  const bodyClasses =
    typeof locals.bodyClasses === 'string' && locals.bodyClasses.trim()
      ? locals.bodyClasses
      : computeRecipeNeoBodyClasses({
          requestPath: typeof locals.currentPath === 'string' ? locals.currentPath : '/',
          baseURL: basePath,
          statusCode: locals.statusCode as number | string | undefined,
          context: locals,
        })

  const devtoolsBundle =
    locals.devtoolsClientConfig !== undefined
      ? null
      : getRecipeNeoClientRuntimeConfig(locals.user as AuthUser | null | undefined)
  if (devtoolsBundle) {
    useScript('/static/js/devtools-loader.js')
  }

  const mergedLocals: Record<string, unknown> = {
    appName: 'recipeNeo',
    basePath,
    assetVersion: config.appEnv === 'development' ? String(Date.now()) : ASSET_VERSION,
    url: (targetPath: string) => buildAppUrl(targetPath, basePath),
    useScript,
    getPageScripts,
    formatMountainDate,
    formatMountainDateTime,
    formatMountainTime,
    bodyClasses,
    devtoolsClientConfig: devtoolsBundle?.config ?? null,
    devtoolsClientConfigJson: devtoolsBundle?.json ?? '',
    ...locals,
  }

  return templateFn(mergedLocals)
}

/**
 * Elysia plugin binding per-request `nonce` and `renderPug(view, data)` to the route context.
 *
 * @param app - Elysia instance
 * @returns Elysia instance with Pug rendering context
 */
export const pugPlugin = <T extends AnyElysia>(app: T) =>
  app.derive({ as: 'global' }, (ctx) => {
    const nonce = generateCspNonce()
    const csrfToken = (ctx as { csrfToken?: string }).csrfToken ?? ''
    const user = (ctx as { user?: AuthUser | null }).user ?? null
    const hasPermission =
      (ctx as { hasPermission?: (p: Permission) => boolean }).hasPermission ?? (() => false)

    return {
      nonce,
      renderPug: (view: string, data: Record<string, unknown> = {}) => {
        const reqObj = (ctx as { request?: Request }).request
        const flash = consumeFlash(
          reqObj,
          (ctx as { cookie?: Record<string, unknown> }).cookie || {},
        )
        const config = getConfig()
        let currentPath = '/'
        if (reqObj?.url) {
          try {
            let pathname = new URL(reqObj.url).pathname || '/'
            if (config.prefix && pathname.startsWith(config.prefix)) {
              pathname = pathname.slice(config.prefix.length) || '/'
            }
            currentPath = pathname.startsWith('/') ? pathname : `/${pathname}`
          } catch {
            currentPath = '/'
          }
        }
        const notificationCounts =
          user && user.id > 0
            ? getUnreadCounts(user)
            : { needsAckCount: 0, unreadCount: 0, totalBadgeCount: 0 }
        const navSections = listSections()
          .filter(
            (s) =>
              s.showInNav &&
              userHasPermissionForScope(user, 'content:read', s.scopePath),
          )
          .map((s) => ({
            id: s.sectionId,
            title: s.title,
            href: `/${s.sectionId}`,
            icon: s.icon,
          }))
        const navAreas = listSystemAreas()
          .filter(
            (area) =>
              area.showInNav &&
              userHasPermissionForScope(user, area.permission, area.scopePath),
          )
          .map((area) => ({
            id: area.id,
            title: area.title,
            route: area.route,
            location: area.location,
            icon: area.icon,
          }))
        const canReadTasks = userHasPermissionForScope(user, 'tasks:read', '/tasks')
        const tasksBadgeCount =
          canReadTasks && user && user.id > 0 ? getTasksBadgeCount(user) : 0
        return renderPug(view, {
          nonce,
          csrfToken,
          user,
          currentUser: user,
          hasPermission,
          hasPermissionForScope: (perm: Permission, targetScope: string) =>
            userHasPermissionForScope(user, perm, targetScope),
          flash,
          currentPath,
          notificationCounts,
          canReadTasks,
          tasksBadgeCount,
          navSections,
          navAreas,
          ...data,
        })
      },
    }
  })
