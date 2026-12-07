/**
 * @file Authenticated user avatar serving (`/avatars/:id`) and self-service
 * profile management (`/profile`) for updating Full Name and JPEG Avatar.
 */

import { Elysia } from 'elysia'
import { recordAuditEvent } from '@/auth/auditService'
import { buildUserAvatarUrl, getUserAvatarBlob, processAvatarBuffer } from '@/auth/avatarService'
import { getUserById, updateUserProfile } from '@/auth/rbacService'
import { buildAppUrl } from '@/config'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { getAuthorInitials } from '@/modules/comments/parser'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Extracts an uploaded File/Blob from an Elysia multipart body field if present and non-empty.
 *
 * @param field - Raw form field value
 * @returns File/Blob with non-zero size, or null
 */
export function extractUploadedFile(field: unknown): File | null {
  if (field instanceof File && field.size > 0) {
    return field
  }
  return null
}

/**
 * Elysia router for `/avatars/:id` and `/profile`.
 */
export const webProfileRoutes = new Elysia()
  .get(
    '/avatars/:id',
    (ctx) => {
      const userId = Number(ctx.params.id)
      const avatar = getUserAvatarBlob(userId)
      if (!avatar) {
        return new Response('Avatar not found', { status: 404 })
      }
      const etag = `"avatar-${userId}-v${avatar.version}"`
      if (ctx.request.headers.get('if-none-match') === etag) {
        return new Response(null, { status: 304 })
      }
      return new Response(new Uint8Array(avatar.blob), {
        headers: {
          'Content-Type': avatar.mime || 'image/jpeg',
          'Cache-Control': 'private, max-age=86400',
          ETag: etag,
        },
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/profile',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const dbUser = user && user.id > 0 ? getUserById(user.id) : null
      const displayName = dbUser?.display_name || user?.displayName || user?.username || 'User'
      const username = dbUser?.username || user?.username || 'user'
      const email = dbUser?.email || user?.email || ''
      const avatarUrl = dbUser ? buildUserAvatarUrl(dbUser.id, dbUser.avatar_version) : null

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('profile.pug', {
        title: 'My Profile',
        profileUser: {
          id: dbUser?.id ?? 0,
          username,
          displayName,
          email,
          initials: getAuthorInitials(displayName, username),
          avatarUrl,
          isRealAccount: Boolean(dbUser),
        },
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/profile',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user || user.id <= 0) {
        return redirectWithFlash(
          buildAppUrl('/profile'),
          'Sign in with a real user account to update your profile.',
          'warning',
        )
      }

      const data = (ctx.body ?? {}) as Record<string, unknown>
      const displayName = String(data.displayName ?? '').trim()
      const removeAvatar = String(data.removeAvatar ?? '') === '1'
      const avatarFile = extractUploadedFile(data.avatar)

      try {
        let avatarBlob: Uint8Array | undefined
        if (avatarFile && !removeAvatar) {
          const bytes = new Uint8Array(await avatarFile.arrayBuffer())
          avatarBlob = await processAvatarBuffer(bytes, avatarFile.name, avatarFile.type)
        }

        const updated = await updateUserProfile(user.id, {
          displayName: displayName || user.username,
          avatarBlob,
          removeAvatar,
        })
        if (!updated) {
          return redirectWithFlash(buildAppUrl('/profile'), 'User account not found.', 'error')
        }

        recordAuditEvent({
          actorUserId: user.id,
          actorUsername: user.username,
          eventType: 'user_profile_updated',
          target: updated.username,
          details: {
            updatedAvatar: Boolean(avatarBlob),
            removedAvatar: removeAvatar,
          },
        })
        return redirectWithFlash(
          buildAppUrl('/profile'),
          'Profile updated successfully.',
          'success',
        )
      } catch (err) {
        return redirectWithFlash(
          buildAppUrl('/profile'),
          err instanceof Error ? err.message : 'Failed to update profile.',
          'error',
        )
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
