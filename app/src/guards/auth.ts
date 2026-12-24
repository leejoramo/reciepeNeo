/**
 * @file Global Plone-Lite Authentication & Path-Scoped RBAC Middleware.
 *
 * When `AUTH_ENABLED=false` (dev passthrough), attaches a synthetic Super User principal.
 * When `AUTH_ENABLED=true`, resolves the authenticated user from the `rs_session` HTTP-only
 * SQLite cookie (or valid `x-api-key`), computes path-scoped roles & powers via `role_grants`,
 * redirects unauthenticated browser requests to `/login?next=...`, and returns `401`/`403` for APIs.
 */

import type { AnyElysia } from 'elysia'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import {
  type EffectiveUserGrant,
  getRoleRank,
  getUserByApiToken,
  getUserBySessionToken,
  getUserGrants,
  normalizeScopePath,
  scopeMatchesPath,
} from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { BINARY_TOOL_PERMISSIONS } from '@/content/systemAreas'
import { extractApiToken, readCookieValue, safeCompare } from './csrf'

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
  | 'content:manage'
  | 'inventory:read'
  | 'inventory:write'
  | 'inventory:manage'
  | 'tasks:read'
  | 'tasks:work'
  | 'tasks:assign'
  | 'tasks:manage'
  | 'admin:stats'
  | 'admin:validate'
  | 'admin:export'
  | 'admin:users'
  | 'api:docs'
  | 'system:health'
  | 'system:logs'
  | 'system:tokens'

/** Complete list of all granular permission keys supported by the RBAC engine. */
export const ALL_PERMISSIONS: readonly Permission[] = [
  'content:read',
  'content:create',
  'content:edit',
  'content:publish',
  'content:delete',
  'content:manage',
  'inventory:read',
  'inventory:write',
  'inventory:manage',
  'tasks:read',
  'tasks:work',
  'tasks:assign',
  'tasks:manage',
  'admin:stats',
  'admin:validate',
  'admin:export',
  'admin:users',
  'api:docs',
  'system:health',
  'system:logs',
  'system:tokens',
] as const

/**
 * Authenticated principal with path-scoped groups, roles, and effective powers.
 */
export interface AuthUser {
  id: number
  username: string
  email: string
  displayName: string
  avatarUrl?: string | null
  groups: string[]
  roles: string[]
  permissions: ReadonlySet<Permission>
  grants?: EffectiveUserGrant[]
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
  grants: [
    {
      roleName: 'Super User',
      scopePath: '/',
      permissions: [...ALL_PERMISSIONS],
    },
  ],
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
function buildAuthUserFromGrants(
  userRow: {
    id: number
    username: string
    email: string
    display_name: string
    avatar_version?: number
  },
  logicalPath: string,
  sessionToken?: string,
): AuthUser {
  const { groups, grants } = getUserGrants(userRow.id)
  const roles = new Set<string>()
  const permissions = new Set<Permission>()
  for (const grant of grants) {
    if (scopeMatchesPath(grant.scopePath, logicalPath)) {
      roles.add(grant.roleName)
      for (const perm of grant.permissions) {
        permissions.add(perm as Permission)
      }
    }
  }
  return {
    id: userRow.id,
    username: userRow.username,
    email: userRow.email,
    displayName: userRow.display_name || userRow.username,
    avatarUrl: buildUserAvatarUrl(userRow.id, userRow.avatar_version),
    groups,
    roles: Array.from(roles),
    permissions,
    grants,
    ...(sessionToken ? { sessionToken } : {}),
  }
}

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
    return buildAuthUserFromGrants(tokenUser, logicalPath)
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

  return buildAuthUserFromGrants(userRow, logicalPath, rawToken)
}

/**
 * Resolves the current user for an incoming request.
 * Returns the synthetic Super User when `AUTH_ENABLED=false`.
 *
 * @param request - Incoming HTTP Request
 * @returns Resolved AuthUser or null
 */
const DEV_BRIDGE_USER: AuthUser = {
  id: -1,
  username: 'dev-bridge',
  email: 'dev-bridge@localhost',
  displayName: 'Dev Editor Bridge',
  groups: [],
  roles: [],
  permissions: new Set<Permission>(),
}

/**
 * Resolves the authenticated principal for an incoming request.
 * Returns the synthetic Super User when `AUTH_ENABLED=false`, or a scoped
 * `dev-bridge` principal strictly when `APP_ENV=development` and `DEV_BRIDGE_TOKEN` matches.
 *
 * @param request - Incoming HTTP Request
 * @returns Resolved AuthUser or null
 */
export async function resolveRequestUser(request: Request): Promise<AuthUser | null> {
  const config = getConfig()
  // Strictly dev-only: allow DEV_BRIDGE_TOKEN on /api/dev/editor-bridge/* endpoints
  if (config.appEnv === 'development' && config.devBridgeToken) {
    const logicalPath = getLogicalRequestPath(request.url)
    if (logicalPath.startsWith('/api/dev/editor-bridge/')) {
      const apiToken = extractApiToken({
        'x-api-key': request.headers.get('x-api-key') ?? undefined,
        authorization: request.headers.get('authorization') ?? undefined,
      })
      if (apiToken && safeCompare(apiToken, config.devBridgeToken)) {
        return DEV_BRIDGE_USER
      }
    }
  }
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
/**
 * Computes the canonical logical content scope path for a module/category/slug,
 * independent of HTTP route shape (`/recipes/...` vs `/api/recipes/...`).
 *
 * @param moduleId - Content module ID (e.g. `'recipes'`, `'blog'`)
 * @param category - Optional category slug
 * @param slug - Optional item slug
 * @returns Normalized logical scope path (e.g. `'/recipes/breakfast/pancakes'`)
 */
export function scopeFor(moduleId: string, category?: string, slug?: string): string {
  const segments = [moduleId, category, slug]
    .map((s) => (s || '').trim().replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
  return normalizeScopePath(`/${segments.join('/')}`)
}

/**
 * Evaluates a user's effective roles against a logical content `scopePath` in memory.
 *
 * @param user - Authenticated user (with pre-loaded `grants`)
 * @param scopePath - Logical content scope path (e.g. `'/recipes/breakfast/pancakes'`)
 * @returns Effective role names for `scopePath`
 */
export function getUserRolesForScope(
  user: AuthUser | null | undefined,
  scopePath: string,
): string[] {
  if (!user) {
    return []
  }
  if (!user.grants) {
    return [...user.roles]
  }
  const matched = new Set<string>()
  for (const grant of user.grants) {
    if (scopeMatchesPath(grant.scopePath, scopePath)) {
      matched.add(grant.roleName)
    }
  }
  return Array.from(matched)
}

/**
 * Checks whether a user holds an explicit exact-scope grant (`Reader` or higher) on a
 * binary operational tool scope (e.g. `/stats`, `/validate-all`, `/api/docs`, `/export-all`).
 * Crucially, `/` grants do NOT match here so a site-wide `Reader` never leaks into tools.
 *
 * @param user - Authenticated user (with pre-loaded `grants`)
 * @param targetScope - Canonical tool scope path (e.g. `'/stats'`)
 * @returns True if the user has an exact-scope grant on `targetScope`
 */
export function hasExplicitScopedToolAccess(
  user: AuthUser | null | undefined,
  targetScope: string,
): boolean {
  if (!user || !user.grants) {
    return false
  }
  const normalizedTarget = normalizeScopePath(targetScope)
  return user.grants.some(
    (g) =>
      normalizeScopePath(g.scopePath) === normalizedTarget &&
      getRoleRank(g.roleName) >= 10,
  )
}

/**
 * Checks whether a user holds a given permission at a specific logical content `scopePath`.
 *
 * @param user - Authenticated user
 * @param permission - Required permission key
 * @param scopePath - Logical content scope path
 * @returns True if authorized at `scopePath`
 */
export function userHasPermissionForScope(
  user: AuthUser | null | undefined,
  permission: Permission,
  scopePath: string,
): boolean {
  if (!user) {
    return false
  }
  if (!user.grants) {
    return userHasPermission(user, permission)
  }
  for (const grant of user.grants) {
    if (!scopeMatchesPath(grant.scopePath, scopePath)) {
      continue
    }
    if (grant.roleName === 'Super User' || grant.permissions.includes(permission)) {
      return true
    }
  }
  const binaryToolScope = BINARY_TOOL_PERMISSIONS[permission]
  if (
    binaryToolScope &&
    normalizeScopePath(scopePath) === binaryToolScope &&
    hasExplicitScopedToolAccess(user, binaryToolScope)
  ) {
    return true
  }
  return false
}

/**
 * Computes effective workflow roles for a user on a content item at `scopePath`,
 * dynamically appending `'Owner'` when the user authored the item (or is creating a new one).
 *
 * @param user - Resolved AuthUser or null
 * @param scopePath - Logical content scope path
 * @param itemAuthor - Username of the content item's author
 * @param isNewItem - True when creating a brand-new item
 * @returns Effective role list including dynamic `'Owner'` when applicable
 */
export function getEffectiveRolesForContent(
  user: AuthUser | null | undefined,
  scopePath: string,
  itemAuthor?: string | null,
  isNewItem: boolean = false,
): string[] {
  if (!user) {
    return []
  }
  const roles = getUserRolesForScope(user, scopePath)
  const isOwner =
    isNewItem ||
    (Boolean(itemAuthor) && itemAuthor!.trim().toLowerCase() === user.username.trim().toLowerCase())

  if (isOwner && !roles.includes('Owner')) {
    roles.push('Owner')
  }
  return roles
}

/**
 * Determines whether a user is allowed to read/list/search a content item based on its
 * logical `scopePath`, workflow `status`, and `author`.
 * - `Published`: requires `content:read` on `scopePath`
 * - `Draft`: requires `content:read` AND one of `Owner`, `Editor`, `Publisher`, `Super User`
 * - `Archived`: requires `content:read` AND `Publisher` or `Super User`
 *
 * @param user - Authenticated user
 * @param scopePath - Logical content scope path
 * @param status - Workflow state (`Published` | `Draft` | `Archived`)
 * @param author - Content item author username
 * @returns True if the user may view this item
 */
export function canReadContentItem(
  user: AuthUser | null | undefined,
  scopePath: string,
  status: string,
  author?: string | null,
): boolean {
  if (!user) {
    return false
  }
  if (!userHasPermissionForScope(user, 'content:read', scopePath)) {
    return false
  }
  const normalizedStatus = (status || 'draft').trim().toLowerCase()
  if (normalizedStatus === 'published') {
    return true
  }
  const roles = new Set(
    getEffectiveRolesForContent(user, scopePath, author, false).map((r) => r.toLowerCase()),
  )
  if (roles.has('super user') || roles.has('publisher')) {
    return true
  }
  if (normalizedStatus === 'archived') {
    return false
  }
  // Draft (or unknown status defaulting to Draft): visible to Owner or Editor+
  return roles.has('owner') || roles.has('editor')
}

/**
 * Computes effective workflow roles for a user on a specific content item using request-scoped roles,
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

const PUBLIC_EXACT_PATHS = new Set(['/login', '/login/local', '/heartbeat', '/manifest.webmanifest'])
const PUBLIC_PREFIX_PATHS = ['/static/', '/auth/oidc/', '/feeds/notifications/']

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

const CONTENT_SCOPED_ITEM_PERMS = new Set<Permission>([
  'content:read',
  'content:create',
  'content:edit',
  'content:publish',
  'content:delete',
])

/**
 * Creates a beforeHandle guard requiring only an authenticated active user
 * (for personal account routes such as `/profile`, `/notifications`, `/confirmations`,
 * and `/avatars/*` that should not depend on `content:read`).
 *
 * @returns Elysia beforeHandle hook
 */
export function requireAuth() {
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
    if (user) {
      return
    }
    const url = new URL(request.url)
    const acceptsJson =
      (request.headers.get('accept') || '').includes('application/json') ||
      url.pathname.includes('/api/')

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
}

/**
 * Creates a beforeHandle guard requiring an authenticated user and specific permission/power.
 * When `AUTH_ENABLED=false`, passes through seamlessly.
 * When `AUTH_ENABLED=true`:
 * - Unauthenticated browser HTML requests redirect (`302`) to `/login?next=<path>`
 * - Unauthenticated API/JSON requests receive `401` JSON
 * - Authenticated users missing the required power receive `403`
 *
 * @param permission - Required permission key
 * @param canonicalScope - Optional canonical resource scope (e.g. `'/inventory'` for `/api/inventory/*`)
 * @returns Elysia beforeHandle hook
 */
export function requirePermission(permission: Permission, canonicalScope?: string) {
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

    const authorized = canonicalScope
      ? userHasPermissionForScope(user, permission, canonicalScope)
      : (() => {
          if (userHasPermission(user, permission)) {
            return true
          }
          // For content item/browsing routes where individual handlers enforce exact item scope,
          // allow entry if the user holds the permission on at least one content scope.
          // Never bypass `content:manage` globally.
          if (
            CONTENT_SCOPED_ITEM_PERMS.has(permission) &&
            user.grants?.some(
              (g) => g.roleName === 'Super User' || g.permissions.includes(permission),
            )
          ) {
            return true
          }
          // Explicit exact-scope grant on a binary operational tool (e.g. Reader on /stats).
          const binaryToolScope = BINARY_TOOL_PERMISSIONS[permission]
          if (binaryToolScope && hasExplicitScopedToolAccess(user, binaryToolScope)) {
            return true
          }
          return false
        })()

    if (!authorized) {
      set.status = 403
      if (acceptsJson) {
        return { error: `Forbidden: missing permission "${permission}"` }
      }
      return `Forbidden: missing permission "${permission}"`
    }
  }
}
