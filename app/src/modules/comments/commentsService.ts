/**
 * @file Comments Service orchestrating `MarkdownCommentStore`, Plone-Lite content authorization,
 * `Archived` read-only locks, `@mention` resolution, `NotificationService` events, and audit logging.
 */

import type { Database } from 'bun:sqlite'
import { recordAuditEvent } from '@/auth/auditService'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import { buildAppUrl } from '@/config'
import { resolveGitAuthor } from '@/content/gitOperations'
import { getDatabase } from '@/database/sqlite'
import {
  type AuthUser,
  canReadContentItem,
  getEffectiveRolesForContent,
  scopeFor,
} from '@/guards/auth'
import {
  deleteNotificationEventsByRef,
  emitNotificationEvent,
  getCommentAckMap,
  syncNotificationEventEdit,
} from '@/modules/notifications/notificationService'
import { getStoredRecipe, updateRecipeCommentCount } from '@/modules/recipes/storage'
import {
  formatMountainTimestamp,
  formatRelativeMountainTime,
  isMountainTimestampOlderThanDays,
} from '@/utils/timeZone'
import { markdownCommentStore } from './markdownStore'
import {
  buildCommentExcerpt,
  extractMentions,
  generateCommentId,
  getAuthorInitials,
  renderCommentHtml,
  stripBlockMarkdown,
} from './parser'
import type { CommentEntry, RenderedComment } from './types'

/** Minimal active-user entry exposed for `@mention` autocomplete (never exposes emails). */
export interface MentionableUser {
  username: string
  displayName: string
}

/** Resolved parent content metadata needed for comment authorization & notifications. */
export interface ParentContentInfo {
  contentType: string
  contentId: string
  title: string
  scopePath: string
  status: string
  author: string
  isArchived: boolean
  viewUrl: string
}

/**
 * Lists active users for `@mention` autocomplete (usernames & display names only).
 *
 * @param db - Optional SQLite database
 * @returns Sorted array of MentionableUser
 */
export function listMentionableUsers(db: Database = getDatabase()): MentionableUser[] {
  const rows = db
    .query<{ username: string; display_name: string }, []>(
      'SELECT username, display_name FROM users WHERE is_active = 1 ORDER BY username',
    )
    .all()
  return rows.map((r) => ({
    username: r.username,
    displayName: r.display_name || r.username,
  }))
}

/**
 * Resolves lowercase usernames to active SQLite user IDs (for `@mention` ack receipts).
 */
function resolveMentionedUserIds(usernames: string[], db: Database = getDatabase()): number[] {
  if (usernames.length === 0) {
    return []
  }
  const ids: number[] = []
  for (const uname of usernames) {
    const row = db
      .query<{ id: number }, [string]>(
        'SELECT id FROM users WHERE lower(username) = lower(?) AND is_active = 1',
      )
      .get(uname)
    if (row) {
      ids.push(row.id)
    }
  }
  return ids
}

/**
 * Loads parent content metadata for a `(contentType, contentId)` pair.
 *
 * @param contentType - Module ID (currently `'recipes'`)
 * @param contentId - Item ID (`<category>/<slug>`)
 * @returns ParentContentInfo or null if not found
 */
export function resolveParentContent(
  contentType: string,
  contentId: string,
): ParentContentInfo | null {
  if (contentType === 'recipes') {
    const stored = getStoredRecipe(contentId)
    if (!stored) {
      return null
    }
    const status = stored.recipe.status || 'Draft'
    return {
      contentType: 'recipes',
      contentId: stored.id,
      title: stored.recipe.title,
      scopePath: scopeFor('recipes', stored.category, stored.slug),
      status,
      author: stored.recipe.author || '',
      isArchived: status.trim().toLowerCase() === 'archived',
      viewUrl: buildAppUrl(`/recipes/${stored.id}`),
    }
  }
  return null
}

function isModeratorOnScope(user: AuthUser | null | undefined, scopePath: string): boolean {
  if (!user) {
    return false
  }
  const roles = new Set(
    getEffectiveRolesForContent(user, scopePath, null, false).map((r) => r.toLowerCase()),
  )
  return roles.has('publisher') || roles.has('super user')
}

/**
 * Loads a username -> `{ displayName, avatarUrl }` lookup map from SQLite for rendering comments.
 */
function loadUserProfileMap(
  db: Database,
): Map<string, { displayName: string; avatarUrl: string | null }> {
  const map = new Map<string, { displayName: string; avatarUrl: string | null }>()
  try {
    const rows = db
      .query<{ id: number; username: string; display_name: string; avatar_version: number }, []>(
        'SELECT id, username, display_name, avatar_version FROM users',
      )
      .all()
    for (const r of rows) {
      map.set(r.username.toLowerCase(), {
        displayName: (r.display_name || r.username).trim(),
        avatarUrl: buildUserAvatarUrl(r.id, r.avatar_version),
      })
    }
  } catch {
    // Fallback to username if users table is unavailable
  }
  return map
}

/**
 * Lists and renders all comments for a content item with display names, initials, avatars,
 * relative timestamps, resolution state, and per-comment edit/delete/ack flags.
 *
 * @param user - Viewing AuthUser
 * @param parent - Resolved ParentContentInfo
 * @param db - Optional SQLite database
 * @returns Array of RenderedComment items
 */
export function listRenderedComments(
  user: AuthUser | null | undefined,
  parent: ParentContentInfo,
  db: Database = getDatabase(),
): RenderedComment[] {
  const entries = markdownCommentStore.list(parent.contentType, parent.contentId)
  const ackMap = getCommentAckMap(parent.contentType, parent.contentId, user?.id ?? null, db)
  const profileMap = loadUserProfileMap(db)
  const canModerate = isModeratorOnScope(user, parent.scopePath)
  const viewerUsername = (user?.username || '').trim().toLowerCase()

  return entries.map((entry) => {
    const isAuthor = Boolean(viewerUsername) && entry.author.toLowerCase() === viewerUsername
    const ackInfo = ackMap.get(entry.id)
    const thumbs = entry.thumbs ?? []
    const profile = profileMap.get(entry.author.toLowerCase())
    const authorDisplayName = profile?.displayName || entry.author
    const isResolved = Boolean(entry.resolvedBy && entry.resolvedAt)
    const isCollapsedResolved =
      isResolved && isMountainTimestampOlderThanDays(entry.resolvedAt, 7)
    return {
      ...entry,
      authorDisplayName,
      authorInitials: getAuthorInitials(authorDisplayName, entry.author),
      authorAvatarUrl: profile?.avatarUrl ?? null,
      relativeTime: formatRelativeMountainTime(entry.timestamp),
      isResolved,
      isCollapsedResolved,
      ...(entry.resolvedAt
        ? { resolvedRelativeTime: formatRelativeMountainTime(entry.resolvedAt) }
        : {}),
      thumbs,
      hasThumbedUp: Boolean(viewerUsername) && thumbs.includes(viewerUsername),
      bodyHtml: renderCommentHtml(entry.bodyMarkdown),
      canEdit: !parent.isArchived && isAuthor,
      canDelete: !parent.isArchived && (isAuthor || canModerate),
      needsAck: Boolean(ackInfo?.needsAck),
      eventId: ackInfo?.eventId,
      acknowledgedBy: ackInfo?.acknowledgedBy ?? [],
    }
  })
}

/**
 * Adds a new comment to `comments.md`, commits to Git, updates the O(1) index count,
 * and emits a `NotificationService` event (with `requires_ack = 1` for `@mentioned` users).
 *
 * @param user - Commenting AuthUser
 * @param parent - Resolved ParentContentInfo
 * @param rawBodyMarkdown - Raw comment Markdown
 * @param db - Optional SQLite database
 * @param parentCommentId - Optional top-level comment ID when posting a 1-level reply
 * @returns Newly created RenderedComment
 */
export async function addComment(
  user: AuthUser,
  parent: ParentContentInfo,
  rawBodyMarkdown: string,
  db: Database = getDatabase(),
  parentCommentId?: string,
): Promise<RenderedComment> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new Error('Forbidden: cannot comment on unreadable content')
  }
  if (parent.isArchived) {
    throw new Error('Archived content is read-only; comments are locked.')
  }

  const cleaned = stripBlockMarkdown(rawBodyMarkdown)
  if (!cleaned) {
    throw new Error('Comment cannot be empty.')
  }

  const existing = markdownCommentStore.list(parent.contentType, parent.contentId)
  const trimmedParentId = parentCommentId?.trim() || undefined
  if (trimmedParentId) {
    const parentEntry = existing.find((c) => c.id === trimmedParentId)
    if (!parentEntry) {
      throw new Error('Parent comment not found.')
    }
    if (parentEntry.parentId) {
      throw new Error('Cannot reply to a reply; only one level of replies is allowed.')
    }
    if (parentEntry.resolvedBy && parentEntry.resolvedAt) {
      throw new Error('Cannot reply to a resolved comment; reopen it first.')
    }
  }

  const newEntry: CommentEntry = {
    id: generateCommentId(),
    ...(trimmedParentId ? { parentId: trimmedParentId } : {}),
    timestamp: formatMountainTimestamp(),
    author: user.username.toLowerCase(),
    bodyMarkdown: cleaned,
    mentions: extractMentions(cleaned),
  }

  const updated = [...existing, newEntry]
  await markdownCommentStore.saveAll(
    parent.contentType,
    parent.contentId,
    updated,
    `Add comment on ${parent.contentType}/${parent.contentId}`,
    resolveGitAuthor(user),
  )

  if (parent.contentType === 'recipes') {
    updateRecipeCommentCount(parent.contentId, updated.length)
  }

  const mentionedUserIds = resolveMentionedUserIds(newEntry.mentions, db)
  const eventId = emitNotificationEvent(
    {
      eventType: 'comment',
      contentType: parent.contentType,
      contentId: parent.contentId,
      contentTitle: parent.title,
      scopePath: parent.scopePath,
      itemStatus: parent.status,
      itemAuthor: parent.author,
      refId: newEntry.id,
      actorUserId: user.id > 0 ? user.id : null,
      actorUsername: user.username,
      excerpt: buildCommentExcerpt(cleaned),
      targetUrl: `${parent.viewUrl}#comment-${newEntry.id}`,
      requireAckUserIds: mentionedUserIds,
    },
    db,
  )

  const authorDisplayName = user.displayName || user.username
  return {
    ...newEntry,
    authorDisplayName,
    authorInitials: getAuthorInitials(authorDisplayName, newEntry.author),
    authorAvatarUrl: user.avatarUrl ?? null,
    relativeTime: formatRelativeMountainTime(newEntry.timestamp),
    isResolved: false,
    isCollapsedResolved: false,
    thumbs: [],
    hasThumbedUp: false,
    bodyHtml: renderCommentHtml(cleaned),
    canEdit: true,
    canDelete: true,
    needsAck: false,
    eventId,
    acknowledgedBy: [],
  }
}

/**
 * Edits an existing comment (author-only, blocked on Archived items), stamps `edited:` in
 * Mountain Time, commits to Git, and updates notification excerpt & new `@mentions`.
 *
 * @param user - Editing AuthUser
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target comment ID
 * @param rawBodyMarkdown - Updated Markdown text
 * @param db - Optional SQLite database
 * @returns Updated RenderedComment
 */
export async function editComment(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
  rawBodyMarkdown: string,
  db: Database = getDatabase(),
): Promise<RenderedComment> {
  if (parent.isArchived) {
    throw new Error('Archived content is read-only; comments cannot be edited.')
  }
  const cleaned = stripBlockMarkdown(rawBodyMarkdown)
  if (!cleaned) {
    throw new Error('Comment cannot be empty.')
  }

  const existing = markdownCommentStore.list(parent.contentType, parent.contentId)
  const idx = existing.findIndex((c) => c.id === commentId)
  if (idx === -1) {
    throw new Error('Comment not found.')
  }
  if (existing[idx].parentId) {
    throw new Error('Replies cannot be resolved directly; resolve the parent comment instead.')
  }
  if (existing[idx].author.toLowerCase() !== user.username.toLowerCase()) {
    throw new Error('Forbidden: only the comment author can edit this comment.')
  }

  const updatedEntry: CommentEntry = {
    ...existing[idx],
    editedAt: formatMountainTimestamp(),
    bodyMarkdown: cleaned,
    mentions: extractMentions(cleaned),
  }
  const updatedList = [...existing]
  updatedList[idx] = updatedEntry

  await markdownCommentStore.saveAll(
    parent.contentType,
    parent.contentId,
    updatedList,
    `Edit comment ${commentId} on ${parent.contentType}/${parent.contentId}`,
    resolveGitAuthor(user),
  )

  const mentionedUserIds = resolveMentionedUserIds(updatedEntry.mentions, db)
  syncNotificationEventEdit(
    parent.contentType,
    parent.contentId,
    commentId,
    buildCommentExcerpt(cleaned),
    mentionedUserIds,
    user.id > 0 ? user.id : null,
    db,
  )

  const ackMap = getCommentAckMap(parent.contentType, parent.contentId, user.id, db)
  const ackInfo = ackMap.get(commentId)

  const thumbs = updatedEntry.thumbs ?? []
  const viewerUsername = user.username.toLowerCase()
  const authorDisplayName = user.displayName || user.username

  return {
    ...updatedEntry,
    authorDisplayName,
    authorInitials: getAuthorInitials(authorDisplayName, updatedEntry.author),
    authorAvatarUrl: user.avatarUrl ?? null,
    relativeTime: formatRelativeMountainTime(updatedEntry.timestamp),
    isResolved: Boolean(updatedEntry.resolvedBy && updatedEntry.resolvedAt),
    isCollapsedResolved:
      Boolean(updatedEntry.resolvedBy && updatedEntry.resolvedAt) &&
      isMountainTimestampOlderThanDays(updatedEntry.resolvedAt, 7),
    ...(updatedEntry.resolvedAt
      ? { resolvedRelativeTime: formatRelativeMountainTime(updatedEntry.resolvedAt) }
      : {}),
    thumbs,
    hasThumbedUp: thumbs.includes(viewerUsername),
    bodyHtml: renderCommentHtml(cleaned),
    canEdit: true,
    canDelete: true,
    needsAck: Boolean(ackInfo?.needsAck),
    eventId: ackInfo?.eventId,
    acknowledgedBy: ackInfo?.acknowledgedBy ?? [],
  }
}

/**
 * Deletes a comment (permitted for comment author or `Publisher`/`Super User`, blocked on Archived),
 * cleans up `comments.md` if empty, commits to Git, updates O(1) cache count, and deletes
 * associated notification events.
 *
 * @param user - Deleting AuthUser
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target comment ID
 * @param db - Optional SQLite database
 */
export async function deleteComment(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
  db: Database = getDatabase(),
): Promise<void> {
  if (parent.isArchived) {
    throw new Error('Archived content is read-only; comments cannot be deleted.')
  }

  const existing = markdownCommentStore.list(parent.contentType, parent.contentId)
  const target = existing.find((c) => c.id === commentId)
  if (!target) {
    throw new Error('Comment not found.')
  }

  const isAuthor = target.author.toLowerCase() === user.username.toLowerCase()
  const canModerate = isModeratorOnScope(user, parent.scopePath)
  if (!isAuthor && !canModerate) {
    throw new Error('Forbidden: you do not have permission to delete this comment.')
  }

  const cascadeIds = new Set<string>([commentId])
  if (!target.parentId) {
    for (const c of existing) {
      if (c.parentId === commentId) {
        cascadeIds.add(c.id)
      }
    }
  }

  const remaining = existing.filter((c) => !cascadeIds.has(c.id))
  await markdownCommentStore.saveAll(
    parent.contentType,
    parent.contentId,
    remaining,
    `Delete comment ${commentId} on ${parent.contentType}/${parent.contentId}`,
    resolveGitAuthor(user),
  )

  if (parent.contentType === 'recipes') {
    updateRecipeCommentCount(parent.contentId, remaining.length)
  }

  for (const deletedId of cascadeIds) {
    deleteNotificationEventsByRef(parent.contentType, parent.contentId, deletedId, db)
  }

  if (!isAuthor) {
    recordAuditEvent(
      {
        actorUserId: user.id > 0 ? user.id : null,
        actorUsername: user.username,
        eventType: 'comment_moderated_delete',
        target: `${parent.contentType}/${parent.contentId}#${commentId}`,
        details: { originalAuthor: target.author },
      },
      db,
    )
  }
}

/**
 * Toggles the authenticated user's thumbs-up reaction on a comment (`> thumbs: @user1, @user2`).
 * Quiet reaction: does not emit a notification and stays separate from `@mention` acknowledgment.
 * Blocked on Archived items.
 *
 * @param user - Authenticated user toggling their thumbs-up
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target comment ID
 * @returns Updated `{ commentId, thumbs, hasThumbedUp }`
 */
export async function toggleCommentThumb(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
): Promise<{ commentId: string; thumbs: string[]; hasThumbedUp: boolean }> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new Error('Forbidden: cannot react to unreadable content')
  }
  if (parent.isArchived) {
    throw new Error('Archived content is read-only; reactions are locked.')
  }

  const existing = markdownCommentStore.list(parent.contentType, parent.contentId)
  const idx = existing.findIndex((c) => c.id === commentId)
  if (idx === -1) {
    throw new Error('Comment not found.')
  }
  if (existing[idx].parentId) {
    throw new Error('Replies cannot be resolved directly; resolve the parent comment instead.')
  }

  const handle = user.username.trim().toLowerCase()
  const currentThumbs = [...(existing[idx].thumbs ?? [])]
  const alreadyPos = currentThumbs.indexOf(handle)
  let hasThumbedUp: boolean
  if (alreadyPos >= 0) {
    currentThumbs.splice(alreadyPos, 1)
    hasThumbedUp = false
  } else {
    currentThumbs.push(handle)
    hasThumbedUp = true
  }

  const updatedList = [...existing]
  updatedList[idx] = {
    ...existing[idx],
    ...(currentThumbs.length > 0 ? { thumbs: currentThumbs } : { thumbs: undefined }),
  }

  await markdownCommentStore.saveAll(
    parent.contentType,
    parent.contentId,
    updatedList,
    `${hasThumbedUp ? 'Add' : 'Remove'} thumbs-up on comment ${commentId} (${parent.contentType}/${parent.contentId})`,
    resolveGitAuthor(user),
  )

  return {
    commentId,
    thumbs: currentThumbs,
    hasThumbedUp,
  }
}

/**
 * Toggles a comment's resolved state (`> resolved: @user · YYYY-MM-DD HH:MM:SS`).
 * Any reader may resolve or reopen a comment (blocked on Archived items).
 * Quiet action: does not emit a notification and stays separate from `@mention` ack.
 *
 * @param user - Authenticated user resolving or reopening the comment
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target comment ID
 * @returns Updated `{ commentId, isResolved, resolvedBy, resolvedAt }`
 */
export async function toggleCommentResolved(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
): Promise<{
  commentId: string
  isResolved: boolean
  resolvedBy?: string
  resolvedAt?: string
}> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new Error('Forbidden: cannot resolve comments on unreadable content')
  }
  if (parent.isArchived) {
    throw new Error('Archived content is read-only; comments cannot be resolved.')
  }

  const existing = markdownCommentStore.list(parent.contentType, parent.contentId)
  const idx = existing.findIndex((c) => c.id === commentId)
  if (idx === -1) {
    throw new Error('Comment not found.')
  }
  if (existing[idx].parentId) {
    throw new Error('Replies cannot be resolved directly; resolve the parent comment instead.')
  }

  const currentlyResolved = Boolean(existing[idx].resolvedBy && existing[idx].resolvedAt)
  const isResolved = !currentlyResolved
  const resolvedBy = isResolved ? user.username.trim().toLowerCase() : undefined
  const resolvedAt = isResolved ? formatMountainTimestamp() : undefined

  const updatedList = [...existing]
  updatedList[idx] = {
    ...existing[idx],
    resolvedBy,
    resolvedAt,
  }

  await markdownCommentStore.saveAll(
    parent.contentType,
    parent.contentId,
    updatedList,
    `${isResolved ? 'Resolve' : 'Reopen'} comment ${commentId} on ${parent.contentType}/${parent.contentId}`,
    resolveGitAuthor(user),
  )

  return {
    commentId,
    isResolved,
    resolvedBy,
    resolvedAt,
  }
}
