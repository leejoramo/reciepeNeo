/**
 * @file Admin RBAC Management routes (`/admin/users`) for Super Users.
 * Manages Users (OIDC-only & break-glass local), offboarding (`is_active`), Groups & memberships,
 * Plone-Lite scoped `role_grants`, user-bound `api_tokens`, and Security `audit_logs`.
 */

import { Elysia } from 'elysia'
import { listRecentAuditLogs, recordAuditEvent } from '@/auth/auditService'
import { buildUserAvatarUrl, processAvatarBuffer } from '@/auth/avatarService'
import {
  addUserToGroup,
  canActorManageGroup,
  canActorManageRole,
  canActorManageUser,
  createApiToken,
  createGroup,
  createUser,
  getRoleGrantById,
  getUserById,
  grantRole,
  listRbacOverview,
  removeUserFromGroup,
  revokeApiToken,
  revokeRoleGrant,
  setUserActive,
  updateUserProfile,
  wouldRemoveLastSuperUser,
} from '@/auth/rbacService'
import { buildAppUrl } from '@/config'
import { type AuthUser, requirePermission, userHasPermissionForScope } from '@/guards/auth'
import { getAuthorInitials } from '@/modules/comments/parser'
import { extractUploadedFile } from '@/routes/web/profile'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function getActorUser(ctx: unknown): AuthUser | null {
  return (ctx as { user?: AuthUser | null }).user ?? null
}

function getActor(ctx: unknown): { id: number | null; username: string } {
  const user = getActorUser(ctx)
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
      const actorUser = getActorUser(ctx)
      const overview = listRbacOverview()
      const auditLogs = listRecentAuditLogs(25)
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const canManageTokens = userHasPermissionForScope(actorUser, 'system:tokens', '/admin/users')
      const usersWithAvatars = overview.users.map((u) => ({
        ...u,
        initials: getAuthorInitials(u.display_name || u.username, u.username),
        avatarUrl: buildUserAvatarUrl(u.id, u.avatar_version),
        canManage: canActorManageUser(actorUser, u.id),
      }))
      const groupsWithAccess = overview.groups.map((g) => ({
        ...g,
        canManage: canActorManageGroup(actorUser, g.id),
      }))
      const assignableRoles = overview.roles.filter((r) =>
        canActorManageRole(actorUser, r.name, '/'),
      )
      const grantsWithAccess = overview.grants.map((g) => ({
        ...g,
        canRevoke: canActorManageRole(actorUser, g.role_name, g.scope_path),
      }))
      const membershipsWithAccess = overview.memberships.map((m) => ({
        ...m,
        canManage: canActorManageGroup(actorUser, m.group_id),
      }))
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_rbac.pug', {
        title: 'Users, Groups, Scoped Roles & Tokens',
        ...overview,
        users: usersWithAvatars,
        groups: groupsWithAccess,
        manageableGroups: groupsWithAccess.filter((g) => g.canManage),
        roles: assignableRoles,
        grants: grantsWithAccess,
        memberships: membershipsWithAccess,
        tokens: canManageTokens ? overview.tokens : [],
        canManageTokens,
        auditLogs,
      })
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .get(
    '/users/:id/edit',
    (ctx) => {
      const targetId = Number(ctx.params.id)
      const actorUser = getActorUser(ctx)
      const target = getUserById(targetId)
      if (!target) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'User not found.', 'error')
      }
      if (!canActorManageUser(actorUser, targetId)) {
        ctx.set.status = 403
        return 'Forbidden: cannot manage a user with equal or higher privilege rank'
      }
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_user_edit.pug', {
        title: `Edit User: ${target.display_name || target.username}`,
        targetUser: {
          ...target,
          initials: getAuthorInitials(target.display_name || target.username, target.username),
          avatarUrl: buildUserAvatarUrl(target.id, target.avatar_version),
        },
      })
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/users/:id/edit',
    async (ctx) => {
      const targetId = Number(ctx.params.id)
      const actorUser = getActorUser(ctx)
      const actor = getActor(ctx)
      const target = getUserById(targetId)
      if (!target) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'User not found.', 'error')
      }
      if (!canActorManageUser(actorUser, targetId)) {
        ctx.set.status = 403
        return 'Forbidden: cannot modify a user with equal or higher privilege rank'
      }

      const data = (ctx.body ?? {}) as Record<string, unknown>
      const displayName = String(data.displayName ?? '').trim()
      const email = String(data.email ?? '').trim()
      const password = String(data.password ?? '')
      const removeAvatar = String(data.removeAvatar ?? '') === '1'
      const avatarFile = extractUploadedFile(data.avatar)

      if (!email) {
        return redirectWithFlash(
          buildAppUrl(`/admin/users/${targetId}/edit`),
          'Email is required.',
          'error',
        )
      }
      if (password.length > 0 && password.length < 8) {
        return redirectWithFlash(
          buildAppUrl(`/admin/users/${targetId}/edit`),
          'New password must be at least 8 characters.',
          'error',
        )
      }

      try {
        let avatarBlob: Uint8Array | undefined
        if (avatarFile && !removeAvatar) {
          const bytes = new Uint8Array(await avatarFile.arrayBuffer())
          avatarBlob = await processAvatarBuffer(bytes, avatarFile.name, avatarFile.type)
        }

        const updated = await updateUserProfile(targetId, {
          displayName: displayName || target.username,
          email,
          password: password || undefined,
          avatarBlob,
          removeAvatar,
        })
        if (!updated) {
          return redirectWithFlash(buildAppUrl('/admin/users'), 'User not found.', 'error')
        }

        recordAuditEvent({
          actorUserId: actor.id,
          actorUsername: actor.username,
          eventType: 'user_updated',
          target: updated.username,
          details: {
            updatedPassword: password.length >= 8,
            updatedAvatar: Boolean(avatarBlob),
            removedAvatar: removeAvatar,
          },
        })
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          `Updated user "${updated.display_name}" (@${updated.username}).`,
          'success',
        )
      } catch (err) {
        return redirectWithFlash(
          buildAppUrl(`/admin/users/${targetId}/edit`),
          err instanceof Error ? err.message : 'Failed to update user.',
          'error',
        )
      }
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
        const avatarFile = extractUploadedFile(data.avatar)
        const created = await createUser({
          username,
          email,
          displayName,
          password: password || undefined,
          allowLocalPassword: password.length >= 8,
        })
        if (avatarFile) {
          const bytes = new Uint8Array(await avatarFile.arrayBuffer())
          const avatarBlob = await processAvatarBuffer(bytes, avatarFile.name, avatarFile.type)
          await updateUserProfile(created.id, { avatarBlob })
        }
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
      const actorUser = getActorUser(ctx)
      const actor = getActor(ctx)

      if (!Number.isInteger(targetId)) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Invalid user ID.', 'error')
      }
      if (!canActorManageUser(actorUser, targetId)) {
        ctx.set.status = 403
        return 'Forbidden: cannot modify a user with equal or higher privilege rank'
      }
      if (actor.id !== null && actor.id === targetId && !nextActive) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'You cannot deactivate your own active admin account.',
          'error',
        )
      }
      if (!nextActive && wouldRemoveLastSuperUser({ type: 'deactivate_user', userId: targetId })) {
        return redirectWithFlash(
          buildAppUrl('/admin/users'),
          'Cannot deactivate the last active Root Super User.',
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
      const actorUser = getActorUser(ctx)
      const actor = getActor(ctx)
      if (!Number.isInteger(userId) || !Number.isInteger(groupId)) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Select both a user and a group.', 'error')
      }
      if (!canActorManageGroup(actorUser, groupId)) {
        ctx.set.status = 403
        return 'Forbidden: cannot modify membership of a privileged group'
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
      const actorUser = getActorUser(ctx)
      const actor = getActor(ctx)
      if (Number.isInteger(groupId) && Number.isInteger(userId)) {
        if (!canActorManageGroup(actorUser, groupId)) {
          ctx.set.status = 403
          return 'Forbidden: cannot modify membership of a privileged group'
        }
        if (wouldRemoveLastSuperUser({ type: 'remove_group_member', groupId, userId })) {
          return redirectWithFlash(
            buildAppUrl('/admin/users'),
            'Cannot remove the last active Root Super User from this group.',
            'error',
          )
        }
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
      const actorUser = getActorUser(ctx)
      const actor = getActor(ctx)

      if (!Number.isInteger(principalId) || !roleName) {
        return redirectWithFlash(buildAppUrl('/admin/users'), 'Select a principal and role.', 'error')
      }
      if (!canActorManageRole(actorUser, roleName, scopePath)) {
        ctx.set.status = 403
        return `Forbidden: cannot grant role "${roleName}" on "${scopePath}"`
      }
      if (principalType === 'group' && !canActorManageGroup(actorUser, principalId)) {
        ctx.set.status = 403
        return 'Forbidden: cannot modify grants on a privileged group'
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
      const actorUser = getActorUser(ctx)
      const actor = getActor(ctx)
      if (Number.isInteger(id)) {
        const existingGrant = getRoleGrantById(id)
        if (existingGrant) {
          if (!canActorManageRole(actorUser, existingGrant.role_name, existingGrant.scope_path)) {
            ctx.set.status = 403
            return `Forbidden: cannot revoke role "${existingGrant.role_name}"`
          }
          if (wouldRemoveLastSuperUser({ type: 'revoke_grant', grantId: id })) {
            return redirectWithFlash(
              buildAppUrl('/admin/users'),
              'Cannot revoke the last active Root Super User grant.',
              'error',
            )
          }
        }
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
    { beforeHandle: requirePermission('system:tokens') },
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
    { beforeHandle: requirePermission('system:tokens') },
  )
