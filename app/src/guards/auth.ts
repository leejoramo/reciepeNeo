/**
 * @file Global Authentication & User/Group/Role/Permission (RBAC) Stub Layer.
 *
 * All Web and API routes plug into `authPlugin` and `requirePermission(permission)`.
 * In Phase 1 (`AUTH_ENABLED=false`), requests pass through with a synthetic dev user
 * carrying full permissions so every route can be developed and tested cleanly.
 * When `AUTH_ENABLED=true`, requests without a resolved authenticated user or required
 * permission are rejected with 401/403.
 */

import type { AnyElysia } from 'elysia'
import { getConfig } from '@/config'

/**
 * Granular permission keys enforced across Web and API routes.
 */
export type Permission =
  | 'recipes:read'
  | 'recipes:write'
  | 'recipes:delete'
  | 'admin:stats'
  | 'admin:validate'
  | 'admin:export'
  | 'api:docs'

export const ALL_PERMISSIONS: readonly Permission[] = [
  'recipes:read',
  'recipes:write',
  'recipes:delete',
  'admin:stats',
  'admin:validate',
  'admin:export',
  'api:docs',
] as const

/**
 * Authenticated principal with resolved groups, roles, and effective permissions.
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
 * Pluggable authentication provider contract for future login implementation.
 */
export interface AuthProvider {
  resolveUser: (request: Request) => Promise<AuthUser | null>
}

const DEV_PASSTHROUGH_USER: AuthUser = {
  id: 0,
  username: 'local-dev',
  email: 'dev@localhost',
  displayName: 'Local Developer',
  groups: ['administrators'],
  roles: ['Super User', 'Publisher', 'Editor', 'Writer', 'Reader', 'admin'],
  permissions: new Set<Permission>(ALL_PERMISSIONS),
}

let registeredProvider: AuthProvider | null = null

/**
 * Registers a concrete AuthProvider (e.g. SQLite session or OIDC) at startup.
 *
 * @param provider - AuthProvider implementation or null to reset
 */
export function registerAuthProvider(provider: AuthProvider | null): void {
  registeredProvider = provider
}

/**
 * Resolves the current user for an incoming request.
 * Returns the dev passthrough user when `AUTH_ENABLED=false`.
 *
 * @param request - Incoming HTTP Request
 * @returns Resolved AuthUser or null
 */
export async function resolveRequestUser(request: Request): Promise<AuthUser | null> {
  const config = getConfig()
  if (!config.authEnabled) {
    return DEV_PASSTHROUGH_USER
  }
  if (!registeredProvider) {
    return null
  }
  return registeredProvider.resolveUser(request)
}

/**
 * Checks whether a user holds a given permission.
 *
 * @param user - Resolved AuthUser or null
 * @param permission - Permission key to verify
 * @returns True if authorized
 */
export function userHasPermission(user: AuthUser | null | undefined, permission: Permission): boolean {
  if (!user) {
    return false
  }
  return user.permissions.has(permission) || user.roles.includes('admin')
}

/**
 * Elysia plugin that derives `user` and `hasPermission` onto every request context.
 *
 * @param app - Elysia instance
 * @returns Elysia instance with derived auth context
 */
export const authPlugin = <T extends AnyElysia>(app: T) =>
  app.derive({ as: 'global' }, async ({ request }) => {
    const user = await resolveRequestUser(request)
    return {
      user,
      hasPermission: (permission: Permission) => userHasPermission(user, permission),
    }
  })

/**
 * Creates a beforeHandle guard requiring an authenticated user and specific permission.
 * When `AUTH_ENABLED=false`, passes through seamlessly.
 *
 * @param permission - Required permission key
 * @returns Elysia beforeHandle hook
 */
export function requirePermission(permission: Permission) {
  return ({ user, request, set }: { user?: AuthUser | null; request: Request; set: { status?: number | string } }) => {
    const config = getConfig()
    if (!config.authEnabled) {
      return
    }

    const acceptsJson =
      (request.headers.get('accept') || '').includes('application/json') ||
      new URL(request.url).pathname.includes('/api/')

    if (!user) {
      set.status = 401
      if (acceptsJson) {
        return { error: 'Authentication required' }
      }
      return 'Authentication required'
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
