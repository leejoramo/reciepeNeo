/**
 * @file Admin RBAC Management routes (`/admin/users`) for Super Users.
 * Manages Users (OIDC-only & break-glass local), offboarding (`is_active`), Groups & memberships,
 * Plone-Lite scoped `role_grants`, user-bound `api_tokens`, and Security `audit_logs`.
 */

import { Elysia } from 'elysia'
import { listRecentAuditLogs, recordAuditEvent } from '@/auth/auditService'
import {
  addUserToGroup,
  createApiToken,
  createGroup,
  createUser,
  grantRole,
  listRbacOverview,
  removeUserFromGroup,
  revokeApiToken,
  revokeRoleGrant,
  setUserActive,
} from '@/auth/rbacService'
import { buildAppUrl } from '@/config'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function getActor(ctx: unknown): { id: number | null; username: string } {
  const user = (ctx as { user?: AuthUser | null }).user
  return {
    id: user && user.id > 0 ? user.id : null,
    username: user?.username || 'system',
  }
}

/**
 * Elysia router for `/admin/users` (users, groups, grants, API tokens, and audit log).
 */
export const webAdminRbacRoutes = new Elysia({ prefix: '/admin' })
  .get(
    '/users',
    (ctx) => {
      const overview = listRbacOverview()
      const auditLogs = listRecentAuditLogs(25)
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_rbac.pug', {
        title: 'Users, Groups, Scoped Roles & Tokens',
        ...overview,
        auditLogs,
      })
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/users',
    async (ctx) => {
      const data = (ctx.body ?? {}) as Record<string, unknown>
      const username = String(data.username ?? '').trim()
      const email = String(data.email ?? '').trim()
      const displayName = String(data.displayName ?? '').trim()
      const password = String(data.password ?? '')
      const actor = getActor(ctx)

      if (!username || !email) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'Username and email are required.',
          'error',
        )
      }
      if (password.length > 0 && password.length < 8) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'Local password must be at least 8 characters (or leave blank for OIDC-only employee).',
          'error',
        )
      }

      try {
        const created = await createUser({
          username,
          email,
          displayName,
          password: password || undefined,
          allowLocalPassword: password.length >= 8,
        })
        recordAuditEvent({
          actorUserId: actor.id,
          actorUsername: actor.username,
          eventType: 'user_created',
          target: created.username,
          details: { allowLocalPassword: Boolean(created.allow_local_password) },
        })
        const modeLabel = created.allow_local_password ? 'local break-glass' : 'OIDC-only'
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          `Created ${modeLabel} user "${created.username}".`,
          'success',
        )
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
    '/users/:id/toggle-active',
    (ctx) => {
      const targetId = Number(ctx.params.id)
      const data = (ctx.body ?? {}) as Record<string, unknown>
      const nextActive = String(data.active ?? '') === '1'
      const actor = getActor(ctx)

      if (!Number.isInteger(targetId)) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Invalid user ID.', 'error')
      }
      if (actor.id !== null && actor.id === targetId && !nextActive) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'You cannot deactivate your own active admin account.',
          'error',
        )
      }

      setUserActive(targetId, nextActive)
      recordAuditEvent({
        actorUserId: actor.id,
        actorUsername: actor.username,
        eventType: nextActive ? 'user_reactivated' : 'user_deactivated',
        target: `user#${targetId}`,
      })
      return redirectWithFlash(
        buildAppUrl('/admin/users'),
        nextActive ? 'Reactivated user account.' : 'Deactivated user account and revoked active sessions.',
        'info',
      )
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/groups',
    (ctx) => {
      const data = (ctx.body ?? {}) as Record<string, unknown>
      const name = String(data.name ?? '').trim()
      const description = String(data.description ?? '').trim()
      const actor = getActor(ctx)
      if (!name) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Group name is required.', 'error')
      }
      createGroup(name, description)
      recordAuditEvent({
        actorUserId: actor.id,
        actorUsername: actor.username,
        eventType: 'group_created',
        target: name,
      })
      return redirectWithFlash(buildAppUrl('/admin/users'), `Created group "${name}".`, 'success')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/groups/members',
    (ctx) => {
      const data = (ctx.body ?? {}) as Record<string, unknown>
      const userId = Number(data.userId)
      const groupId = Number(data.groupId)
      const actor = getActor(ctx)
      if (!Number.isInteger(userId) || !Number.isInteger(groupId)) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Select both a user and a group.', 'error')
      }
      addUserToGroup(userId, groupId)
      recordAuditEvent({
        actorUserId: actor.id,
        actorUsername: actor.username,
        eventType: 'group_member_added',
        target: `user#${userId}->group#${groupId}`,
      })
      return redirectWithFlash(buildAppUrl('/admin/users'), 'Added user to group.', 'success')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/groups/:groupId/members/:userId/remove',
    (ctx) => {
      const groupId = Number(ctx.params.groupId)
      const userId = Number(ctx.params.userId)
      const actor = getActor(ctx)
      if (Number.isInteger(groupId) && Number.isInteger(userId)) {
        removeUserFromGroup(userId, groupId)
        recordAuditEvent({
          actorUserId: actor.id,
          actorUsername: actor.username,
          eventType: 'group_member_removed',
          target: `user#${userId}<-group#${groupId}`,
        })
      }
      return redirectWithFlash(buildAppUrl('/admin/users'), 'Removed user from group.', 'info')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/grants',
    (ctx) => {
      const data = (ctx.body ?? {}) as Record<string, unknown>
      const principalType = data.principalType === 'group' ? 'group' : 'user'
      const principalId = Number(data.principalId)
      const roleName = String(data.roleName ?? '').trim()
      const scopePath = String(data.scopePath ?? '/').trim() || '/'
      const actor = getActor(ctx)

      if (!Number.isInteger(principalId) || !roleName) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Select a principal and role.', 'error')
      }

      grantRole(principalType, principalId, roleName, scopePath)
      recordAuditEvent({
        actorUserId: actor.id,
        actorUsername: actor.username,
        eventType: 'role_granted',
        target: `${principalType}#${principalId}`,
        details: { roleName, scopePath },
      })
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
    (ctx) => {
      const id = Number(ctx.params.id)
      const actor = getActor(ctx)
      if (Number.isInteger(id)) {
        revokeRoleGrant(id)
        recordAuditEvent({
          actorUserId: actor.id,
          actorUsername: actor.username,
          eventType: 'role_revoked',
          target: `grant#${id}`,
        })
      }
      return redirectWithFlash(buildAppUrl('/admin/users'), 'Revoked role grant.', 'info')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/tokens',
    (ctx) => {
      const data = (ctx.body ?? {}) as Record<string, unknown>
      const userId = Number(data.userId)
      const name = String(data.name ?? '').trim()
      const actor = getActor(ctx)
      if (!Number.isInteger(userId) || !name) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'Select an owning user and token name.',
          'error',
        )
      }
      const created = createApiToken(userId, name)
      recordAuditEvent({
        actorUserId: actor.id,
        actorUsername: actor.username,
        eventType: 'api_token_created',
        target: `user#${userId}:${name}`,
      })
      return redirectWithFlash(
        buildAppUrl('/admin/users'),
        `Created API token "${name}" (copy now, shown once): ${created.token}`,
        'success',
      )
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/tokens/:id/revoke',
    (ctx) => {
      const id = Number(ctx.params.id)
      const actor = getActor(ctx)
      if (Number.isInteger(id)) {
        revokeApiToken(id)
        recordAuditEvent({
          actorUserId: actor.id,
          actorUsername: actor.username,
          eventType: 'api_token_revoked',
          target: `token#${id}`,
        })
      }
      return redirectWithFlash(buildAppUrl('/admin/users'), 'Revoked API token.', 'info')
    },
    { beforeHandle: requirePermission('admin:users') },
  )
