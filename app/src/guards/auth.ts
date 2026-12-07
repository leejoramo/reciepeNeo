/**
 * @file Global Plone-Lite Authentication & Path-Scoped RBAC Middleware.
 *
 * When `AUTH_ENABLED=false` (dev passthrough), attaches a synthetic Super User principal.
 * When `AUTH_ENABLED=true`, resolves the authenticated user from the `rs_session` HTTP-only
 * SQLite cookie (or valid `x-api-key`), computes path-scoped roles & powers via `role_grants`,
 * redirects unauthenticated browser requests to `/login?next=...`, and returns `401`/`403` for APIs.
 */

import type { AnyElysia } from 'elysia'
import { getUserByApiToken, getUserBySessionToken, resolveScopedAccess } from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { extractApiToken, readCookieValue } from './csrf'

/** HTTP-only session cookie name used when `AUTH_ENABLED=true`. */
export const SESSION_COOKIE_NAME = 'rs_session'

/**
 * Granular permission/power keys enforced across Web and API routes.
 */
export type Permission =
  | 'content:read'
  | 'content:create'
  | 'content:edit'
  | 'content:publish'
  | 'content:delete'
  | 'admin:stats'
  | 'admin:validate'
  | 'admin:export'
  | 'admin:users'
  | 'api:docs'

/** Complete list of all granular permission keys supported by the RBAC engine. */
export const ALL_PERMISSIONS: readonly Permission[] = [
  'content:read',
  'content:create',
  'content:edit',
  'content:publish',
  'content:delete',
  'admin:stats',
  'admin:validate',
  'admin:export',
  'admin:users',
  'api:docs',
] as const

/**
 * Authenticated principal with path-scoped groups, roles, and effective powers.
 */
export interface AuthUser {
  id: number
  username: string
  email: string
  displayName: string
  groups: string[]
  roles: string[]
  permissions: ReadonlySet<Permission>
  sessionToken?: string
}

/**
 * Pluggable authentication provider contract (defaults to SQLite session + scoped RBAC).
 */
export interface AuthProvider {
  resolveUser: (request: Request) => Promise<AuthUser | null>
}

const DEV_PASSTHROUGH_USER: AuthUser = {
  id: 0,
  username: 'local-dev',
  email: 'dev@localhost',
  displayName: 'Local Developer',
  groups: ['Administrators'],
  roles: ['Super User', 'Publisher', 'Editor', 'Writer', 'Reader'],
  permissions: new Set<Permission>(ALL_PERMISSIONS),
}

let customProvider: AuthProvider | null = null

/**
 * Registers a custom AuthProvider override (or `null` to use the built-in SQLite RBAC provider).
 *
 * @param provider - Custom AuthProvider or null
 */
export function registerAuthProvider(provider: AuthProvider | null): void {
  customProvider = provider
}

/**
 * Strips the configured `APP_PREFIX` from a request pathname so `scope_path` matching
 * works identically behind `/recipeNeo` in dev and `/` in production.
 *
 * @param requestUrl - Full request URL string
 * @returns Normalized logical path (e.g. `/recipes/breakfast/blueberry-pancakes`)
 */
export function getLogicalRequestPath(requestUrl: string): string {
  const config = getConfig()
  let pathname = new URL(requestUrl).pathname
  if (config.prefix && pathname.startsWith(config.prefix)) {
    pathname = pathname.slice(config.prefix.length) || '/'
  }
  return pathname.startsWith('/') ? pathname : `/${pathname}`
}

/**
 * Built-in SQLite session + Plone-Lite path-scoped RBAC resolver.
 *
 * @param request - Incoming HTTP Request
 * @returns Resolved AuthUser or null
 */
async function resolveSqliteSessionUser(request: Request): Promise<AuthUser | null> {
  const logicalPath = getLogicalRequestPath(request.url)

  // 1. Machine-to-machine user-bound API token authentication (inherits owning user's scoped grants)
  const rawApiToken = extractApiToken({
    'x-api-key': request.headers.get('x-api-key') ?? undefined,
    'authorization': request.headers.get('authorization') ?? undefined,
  })
  if (rawApiToken) {
    const tokenUser = getUserByApiToken(rawApiToken)
    if (!tokenUser) {
      return null
    }
    const scoped = resolveScopedAccess(tokenUser.id, logicalPath)
    return {
      id: tokenUser.id,
      username: tokenUser.username,
      email: tokenUser.email,
      displayName: tokenUser.display_name || tokenUser.username,
      groups: scoped.groups,
      roles: scoped.roles,
      permissions: scoped.permissions as ReadonlySet<Permission>,
    }
  }

  // 2. Browser HTTP-only SQLite session cookie
  const rawToken = readCookieValue(request.headers.get('cookie'), SESSION_COOKIE_NAME)
  if (!rawToken) {
    return null
  }

  const userRow = getUserBySessionToken(rawToken)
  if (!userRow) {
    return null
  }

  const scoped = resolveScopedAccess(userRow.id, logicalPath)

  return {
    id: userRow.id,
    username: userRow.username,
    email: userRow.email,
    displayName: userRow.display_name || userRow.username,
    groups: scoped.groups,
    roles: scoped.roles,
    permissions: scoped.permissions as ReadonlySet<Permission>,
    sessionToken: rawToken,
  }
}

/**
 * Resolves the current user for an incoming request.
 * Returns the synthetic Super User when `AUTH_ENABLED=false`.
 *
 * @param request - Incoming HTTP Request
 * @returns Resolved AuthUser or null
 */
export async function resolveRequestUser(request: Request): Promise<AuthUser | null> {
  const config = getConfig()
  if (!config.authEnabled) {
    return DEV_PASSTHROUGH_USER
  }
  if (customProvider) {
    return customProvider.resolveUser(request)
  }
  return resolveSqliteSessionUser(request)
}

/**
 * Checks whether a user holds a given permission/power.
 *
 * @param user - Resolved AuthUser or null
 * @param permission - Permission key to verify
 * @returns True if authorized
 */
export function userHasPermission(user: AuthUser | null | undefined, permission: Permission): boolean {
  if (!user) {
    return false
  }
  if (user.roles.includes('Super User')) {
    return true
  }
  return user.permissions.has(permission)
}

/**
 * Computes effective workflow roles for a user on a specific content item,
 * dynamically appending `'Owner'` when the user authored the item (or is creating a new one).
 *
 * @param user - Resolved AuthUser or null
 * @param itemAuthor - Username of the content item's author (or `null` when creating new)
 * @param isNewItem - True when creating a brand-new item
 * @returns Effective role list including dynamic `'Owner'` when applicable
 */
export function getEffectiveRolesForItem(
  user: AuthUser | null | undefined,
  itemAuthor?: string | null,
  isNewItem: boolean = false,
): string[] {
  if (!user) {
    return []
  }
  const roles = [...user.roles]
  const isOwner =
    isNewItem ||
    (Boolean(itemAuthor) && itemAuthor!.trim().toLowerCase() === user.username.trim().toLowerCase())

  if (isOwner && !roles.includes('Owner')) {
    roles.push('Owner')
  }
  return roles
}

const PUBLIC_EXACT_PATHS = new Set(['/login', '/login/local', '/heartbeat'])
const PUBLIC_PREFIX_PATHS = ['/static/', '/auth/oidc/']

/**
 * Checks whether a normalized logical path (with `APP_PREFIX` stripped) is on the
 * explicit public allow-list accessible without an authenticated session.
 *
 * @param logicalPath - Normalized request pathname (e.g. `'/login'`, `'/recipes'`)
 * @returns True if the path is publicly accessible without authentication
 */
export function isPublicPath(logicalPath: string): boolean {
  const normalized = logicalPath.length > 1 ? logicalPath.replace(/\/+$/, '') : logicalPath
  if (PUBLIC_EXACT_PATHS.has(normalized)) {
    return true
  }
  return PUBLIC_PREFIX_PATHS.some((prefix) => logicalPath.startsWith(prefix))
}

/**
 * Elysia plugin that derives `user` and `hasPermission` onto every request context,
 * and enforces global default-deny authentication when `AUTH_ENABLED=true` on all
 * routes outside the explicit public allow-list (`isPublicPath`).
 *
 * @param app - Elysia instance
 * @returns Elysia instance with derived auth context and default-deny guard
 */
export const authPlugin = <T extends AnyElysia>(app: T) =>
  app
    .derive({ as: 'global' }, async ({ request }) => {
      const user = await resolveRequestUser(request)
      return {
        user,
        hasPermission: (permission: Permission) => userHasPermission(user, permission),
      }
    })
    .onBeforeHandle({ as: 'global' }, (ctx) => {
      const config = getConfig()
      if (!config.authEnabled) {
        return
      }
      const user = (ctx as { user?: AuthUser | null }).user
      if (user) {
        return
      }
      const logicalPath = getLogicalRequestPath(ctx.request.url)
      if (isPublicPath(logicalPath)) {
        return
      }

      const url = new URL(ctx.request.url)
      const acceptsJson =
        (ctx.request.headers.get('accept') || '').includes('application/json') ||
        url.pathname.includes('/api/')

      if (acceptsJson) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const nextTarget = `${url.pathname}${url.search}`
      const loginUrl = buildAppUrl(`/login?next=${encodeURIComponent(nextTarget)}`)
      return new Response(null, {
        status: 302,
        headers: { Location: loginUrl },
      })
    })

/**
 * Creates a beforeHandle guard requiring an authenticated user and specific permission/power.
 * When `AUTH_ENABLED=false`, passes through seamlessly.
 * When `AUTH_ENABLED=true`:
 * - Unauthenticated browser HTML requests redirect (`302`) to `/login?next=<path>`
 * - Unauthenticated API/JSON requests receive `401` JSON
 * - Authenticated users missing the required power receive `403`
 *
 * @param permission - Required permission key
 * @returns Elysia beforeHandle hook
 */
export function requirePermission(permission: Permission) {
  return ({
    user,
    request,
    set,
  }: {
    user?: AuthUser | null
    request: Request
    set: { status?: number | string }
  }) => {
    const config = getConfig()
    if (!config.authEnabled) {
      return
    }

    const url = new URL(request.url)
    const acceptsJson =
      (request.headers.get('accept') || '').includes('application/json') ||
      url.pathname.includes('/api/')

    if (!user) {
      if (acceptsJson) {
        set.status = 401
        return { error: 'Authentication required' }
      }
      const nextTarget = `${url.pathname}${url.search}`
      const loginUrl = buildAppUrl(`/login?next=${encodeURIComponent(nextTarget)}`)
      return new Response(null, {
        status: 302,
        headers: { Location: loginUrl },
      })
    }

    if (!userHasPermission(user, permission)) {
      set.status = 403
      if (acceptsJson) {
        return { error: `Forbidden: missing permission "${permission}"` }
      }
      return `Forbidden: missing permission "${permission}"`
    }
  }
}
