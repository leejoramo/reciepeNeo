/**
 * @file Admin RBAC Management routes (`/admin/users`) for Super Users.
 * Manages Users, Groups, group memberships, and Plone-Lite scoped `role_grants`.
 */

import { Elysia } from 'elysia'
import {
  addUserToGroup,
  createGroup,
  createUser,
  grantRole,
  listRbacOverview,
  revokeRoleGrant,
} from '@/auth/rbacService'
import { buildAppUrl } from '@/config'
import { requirePermission } from '@/guards/auth'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router for `/admin/users` (and group/grant mutations).
 */
export const webAdminRbacRoutes = new Elysia({ prefix: '/admin' })
  .get(
    '/users',
    (ctx) => {
      const overview = listRbacOverview()
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_rbac.pug', {
        title: 'Users, Groups & Scoped Roles',
        ...overview,
      })
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/users',
    async ({ body }) => {
      const data = (body ?? {}) as Record<string, unknown>
      const username = String(data.username ?? '').trim()
      const email = String(data.email ?? '').trim()
      const displayName = String(data.displayName ?? '').trim()
      const password = String(data.password ?? '')

      if (!username || !email || password.length < 8) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'Username, email, and a password of at least 8 characters are required.',
          'error',
        )
      }

      try {
        await createUser({ username, email, displayName, password })
        return redirectWithFlash(buildAppUrl('/admin/users'), `Created user "${username}".`, 'success')
      } catch (err) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          err instanceof Error ? err.message : 'Failed to create user',
          'error',
        )
      }
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/groups',
    ({ body }) => {
      const data = (body ?? {}) as Record<string, unknown>
      const name = String(data.name ?? '').trim()
      const description = String(data.description ?? '').trim()
      if (!name) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Group name is required.', 'error')
      }
      createGroup(name, description)
      return redirectWithFlash(buildAppUrl('/admin/users'), `Created group "${name}".`, 'success')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/groups/members',
    ({ body }) => {
      const data = (body ?? {}) as Record<string, unknown>
      const userId = Number(data.userId)
      const groupId = Number(data.groupId)
      if (!Number.isInteger(userId) || !Number.isInteger(groupId)) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Select both a user and a group.', 'error')
      }
      addUserToGroup(userId, groupId)
      return redirectWithFlash(buildAppUrl('/admin/users'), 'Added user to group.', 'success')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/grants',
    ({ body }) => {
      const data = (body ?? {}) as Record<string, unknown>
      const principalType = data.principalType === 'group' ? 'group' : 'user'
      const principalId = Number(data.principalId)
      const roleName = String(data.roleName ?? '').trim()
      const scopePath = String(data.scopePath ?? '/').trim() || '/'

      if (!Number.isInteger(principalId) || !roleName) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Select a principal and role.', 'error')
      }

      grantRole(principalType, principalId, roleName, scopePath)
      return redirectWithFlash(
        buildAppUrl('/admin/users'),
        `Granted "${roleName}" on "${scopePath}".`,
        'success',
      )
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/grants/:id/revoke',
    ({ params }) => {
      const id = Number(params.id)
      if (Number.isInteger(id)) {
        revokeRoleGrant(id)
      }
      return redirectWithFlash(buildAppUrl('/admin/users'), 'Revoked role grant.', 'info')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
