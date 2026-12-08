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
  isAllowedReactionEmoji,
  type MentionUserProfile,
  normalizeReactionsMap,
  renderCommentHtml,
  stripBlockMarkdown,
} from './parser'
import {
  ALLOWED_REACTION_EMOJIS,
  type CommentEntry,
  MAX_COMMENT_LENGTH,
  type ReactionEmoji,
  type RenderedComment,
} from './types'

/** Typed error carrying an explicit HTTP status code for comment mutations. */
export class CommentServiceError extends Error {
  readonly statusCode: number

  /**
   * Creates a typed CommentServiceError.
   *
   * @param statusCode - HTTP status code (e.g. 400, 403, 404, 409)
   * @param message - Safe user-facing error message
   */
  constructor(statusCode: number, message: string) {
    super(message)
    this.name = 'CommentServiceError'
    this.statusCode = statusCode
  }
}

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

/** Pluggable resolver function mapping a `contentId` to `ParentContentInfo`. */
export type CommentableContentResolver = (contentId: string) => ParentContentInfo | null

const contentResolvers = new Map<string, CommentableContentResolver>()

/**
 * Registers a content-type resolver so any future CMS module (Blog, Tasks, Calendar)
 * can opt into comments without modifying `commentsService.ts`.
 *
 * @param contentType - Module identifier (e.g. `'recipes'`, `'blog'`)
 * @param resolver - Function resolving `contentId` to `ParentContentInfo | null`
 */
export function registerCommentableResolver(
  contentType: string,
  resolver: CommentableContentResolver,
): void {
  contentResolvers.set(contentType.trim().toLowerCase(), resolver)
}

registerCommentableResolver('recipes', (contentId) => {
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
})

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
 * Loads parent content metadata for a `(contentType, contentId)` pair via registered resolvers.
 *
 * @param contentType - Module ID (e.g. `'recipes'`)
 * @param contentId - Item ID (`<category>/<slug>`)
 * @returns ParentContentInfo or null if not found
 */
export function resolveParentContent(
  contentType: string,
  contentId: string,
): ParentContentInfo | null {
  const resolver = contentResolvers.get(contentType.trim().toLowerCase())
  return resolver ? resolver(contentId) : null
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

function loadUserProfileMap(db: Database): Map<string, MentionUserProfile> {
  const map = new Map<string, MentionUserProfile>()
  try {
    const rows = db
      .query<{ id: number; username: string; display_name: string; avatar_version: number }, []>(
        'SELECT id, username, display_name, avatar_version FROM users',
      )
      .all()
    for (const r of rows) {
      const displayName = (r.display_name || r.username).trim()
      map.set(r.username.toLowerCase(), {
        displayName,
        avatarUrl: buildUserAvatarUrl(r.id, r.avatar_version),
        initials: getAuthorInitials(displayName, r.username),
      })
    }
  } catch {
    // Fallback to username if users table is unavailable
  }
  return map
}

function findUserReaction(
  reactions: Record<string, string[]>,
  username: string,
): ReactionEmoji | null {
  if (!username) {
    return null
  }
  for (const emoji of ALLOWED_REACTION_EMOJIS) {
    if (reactions[emoji]?.includes(username)) {
      return emoji
    }
  }
  return null
}

function validateCommentBody(rawBodyMarkdown: string): string {
  if (rawBodyMarkdown.length > MAX_COMMENT_LENGTH) {
    throw new CommentServiceError(
      400,
      `Comment is too long (maximum ${MAX_COMMENT_LENGTH} characters).`,
    )
  }
  const cleaned = stripBlockMarkdown(rawBodyMarkdown)
  if (!cleaned) {
    throw new CommentServiceError(400, 'Comment cannot be empty.')
  }
  if (cleaned.length > MAX_COMMENT_LENGTH) {
    throw new CommentServiceError(
      400,
      `Comment is too long (maximum ${MAX_COMMENT_LENGTH} characters).`,
    )
  }
  return cleaned
}

function toRenderedComment(
  entry: CommentEntry,
  opts: {
    parent: ParentContentInfo
    viewerUsername: string
    canModerate: boolean
    authorDisplayName: string
    authorAvatarUrl: string | null
    mentionProfiles?: ReadonlyMap<string, MentionUserProfile>
    ackInfo?: { needsAck: boolean; eventId?: number; acknowledgedBy: string[] }
  },
): RenderedComment {
  const isAuthor =
    Boolean(opts.viewerUsername) && entry.author.toLowerCase() === opts.viewerUsername
  const contentAuthor = (opts.parent.author || '').trim().toLowerCase()
  const reactions = normalizeReactionsMap(entry.reactions)
  const isResolved = Boolean(entry.resolvedBy && entry.resolvedAt)

  return {
    ...entry,
    authorDisplayName: opts.authorDisplayName,
    authorInitials: getAuthorInitials(opts.authorDisplayName, entry.author),
    authorAvatarUrl: opts.authorAvatarUrl,
    isContentAuthor: Boolean(contentAuthor) && entry.author.toLowerCase() === contentAuthor,
    relativeTime: formatRelativeMountainTime(entry.timestamp),
    isResolved,
    isCollapsedResolved: isResolved && isMountainTimestampOlderThanDays(entry.resolvedAt, 7),
    ...(entry.resolvedAt
      ? { resolvedRelativeTime: formatRelativeMountainTime(entry.resolvedAt) }
      : {}),
    reactions,
    userReaction: findUserReaction(reactions, opts.viewerUsername),
    bodyHtml: renderCommentHtml(entry.bodyMarkdown, opts.mentionProfiles),
    canEdit: !opts.parent.isArchived && isAuthor,
    canDelete: !opts.parent.isArchived && (isAuthor || opts.canModerate),
    needsAck: Boolean(opts.ackInfo?.needsAck),
    eventId: opts.ackInfo?.eventId,
    acknowledgedBy: opts.ackInfo?.acknowledgedBy ?? [],
  }
}

/**
 * Lists and renders all comments for a content item with display names, initials, avatars,
 * Author badge flags, relative timestamps, resolution state, single-choice reactions, and
 * per-comment edit/delete/ack flags.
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
    const profile = profileMap.get(entry.author.toLowerCase())
    return toRenderedComment(entry, {
      parent,
      viewerUsername,
      canModerate,
      authorDisplayName: profile?.displayName || entry.author,
      authorAvatarUrl: profile?.avatarUrl ?? null,
      mentionProfiles: profileMap,
      ackInfo: ackMap.get(entry.id),
    })
  })
}

/**
 * Adds a new top-level comment or 1-level reply atomically inside `withRepoLock()`,
 * updates the O(1) index count, and emits a `NotificationService` event.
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
    throw new CommentServiceError(403, 'Forbidden: cannot comment on unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; comments are locked.')
  }

  const cleaned = validateCommentBody(rawBodyMarkdown)
  const trimmedParentId = parentCommentId?.trim() || undefined

  const { newEntry, totalCount } = await markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      if (trimmedParentId) {
        const parentEntry = existing.find((c) => c.id === trimmedParentId)
        if (!parentEntry) {
          throw new CommentServiceError(404, 'Parent comment not found.')
        }
        if (parentEntry.parentId) {
          throw new CommentServiceError(
            400,
            'Cannot reply to a reply; only one level of replies is allowed.',
          )
        }
        if (parentEntry.resolvedBy && parentEntry.resolvedAt) {
          throw new CommentServiceError(
            409,
            'Cannot reply to a resolved comment; reopen it first.',
          )
        }
      }

      const entry: CommentEntry = {
        id: generateCommentId(),
        ...(trimmedParentId ? { parentId: trimmedParentId } : {}),
        timestamp: formatMountainTimestamp(),
        author: user.username.toLowerCase(),
        bodyMarkdown: cleaned,
        mentions: extractMentions(cleaned),
      }
      const next = [...existing, entry]
      return {
        comments: next,
        commitMessage: `Add comment on ${parent.contentType}/${parent.contentId}`,
        result: { newEntry: entry, totalCount: next.length },
      }
    },
    resolveGitAuthor(user),
  )

  if (parent.contentType === 'recipes') {
    updateRecipeCommentCount(parent.contentId, totalCount)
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

  const profileMap = newEntry.mentions.length > 0 ? loadUserProfileMap(db) : undefined
  return toRenderedComment(newEntry, {
    parent,
    viewerUsername: user.username.toLowerCase(),
    canModerate: true,
    authorDisplayName: user.displayName || user.username,
    authorAvatarUrl: user.avatarUrl ?? null,
    mentionProfiles: profileMap,
    ackInfo: { needsAck: false, eventId, acknowledgedBy: [] },
  })
}

/**
 * Edits an existing comment atomically (author-only, blocked on Archived items), stamps `edited:`
 * in Mountain Time, commits to Git, and updates notification excerpt & new `@mentions`.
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
    throw new CommentServiceError(409, 'Archived content is read-only; comments cannot be edited.')
  }
  const cleaned = validateCommentBody(rawBodyMarkdown)

  const updatedEntry = await markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      const idx = existing.findIndex((c) => c.id === commentId)
      if (idx === -1) {
        throw new CommentServiceError(404, 'Comment not found.')
      }
      if (existing[idx].author.toLowerCase() !== user.username.toLowerCase()) {
        throw new CommentServiceError(403, 'Forbidden: only the comment author can edit this comment.')
      }

      const nextEntry: CommentEntry = {
        ...existing[idx],
        editedAt: formatMountainTimestamp(),
        bodyMarkdown: cleaned,
        mentions: extractMentions(cleaned),
      }
      const nextList = [...existing]
      nextList[idx] = nextEntry
      return {
        comments: nextList,
        commitMessage: `Edit comment ${commentId} on ${parent.contentType}/${parent.contentId}`,
        result: nextEntry,
      }
    },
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
  const profileMap = updatedEntry.mentions.length > 0 ? loadUserProfileMap(db) : undefined
  return toRenderedComment(updatedEntry, {
    parent,
    viewerUsername: user.username.toLowerCase(),
    canModerate: true,
    authorDisplayName: user.displayName || user.username,
    authorAvatarUrl: user.avatarUrl ?? null,
    mentionProfiles: profileMap,
    ackInfo: ackMap.get(commentId),
  })
}

/**
 * Deletes a comment atomically (permitted for comment author or `Publisher`/`Super User`,
 * blocked on Archived), cascade-deleting any 1-level replies and their SQLite notifications.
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
    throw new CommentServiceError(409, 'Archived content is read-only; comments cannot be deleted.')
  }

  const canModerate = isModeratorOnScope(user, parent.scopePath)
  const { targetAuthor, isAuthor, cascadeIds, remainingCount } = await markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      const target = existing.find((c) => c.id === commentId)
      if (!target) {
        throw new CommentServiceError(404, 'Comment not found.')
      }
      const ownComment = target.author.toLowerCase() === user.username.toLowerCase()
      if (!ownComment && !canModerate) {
        throw new CommentServiceError(
          403,
          'Forbidden: you do not have permission to delete this comment.',
        )
      }

      const idsToRemove = new Set<string>([commentId])
      if (!target.parentId) {
        for (const c of existing) {
          if (c.parentId === commentId) {
            idsToRemove.add(c.id)
          }
        }
      }
      const remaining = existing.filter((c) => !idsToRemove.has(c.id))
      return {
        comments: remaining,
        commitMessage: `Delete comment ${commentId} on ${parent.contentType}/${parent.contentId}`,
        result: {
          targetAuthor: target.author,
          isAuthor: ownComment,
          cascadeIds: idsToRemove,
          remainingCount: remaining.length,
        },
      }
    },
    resolveGitAuthor(user),
  )

  if (parent.contentType === 'recipes') {
    updateRecipeCommentCount(parent.contentId, remainingCount)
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
        details: { originalAuthor: targetAuthor },
      },
      db,
    )
  }
}

/**
 * Toggles the authenticated user's single-choice reaction emoji (`👍`, `❤️`, `🎉`, `👀`) atomically.
 * Selecting a different emoji switches the user's reaction; selecting their active emoji removes it.
 *
 * @param user - Authenticated user reacting
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target comment ID
 * @param emoji - One of the 4 allowed reaction emojis
 * @returns Updated `{ commentId, reactions, userReaction }`
 */
export async function toggleCommentReaction(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
  emoji: string,
): Promise<{
  commentId: string
  reactions: Record<string, string[]>
  userReaction: ReactionEmoji | null
}> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new CommentServiceError(403, 'Forbidden: cannot react to unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; reactions are locked.')
  }
  if (!isAllowedReactionEmoji(emoji)) {
    throw new CommentServiceError(400, `Unsupported reaction emoji: "${emoji}"`)
  }

  const handle = user.username.trim().toLowerCase()
  return markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      const idx = existing.findIndex((c) => c.id === commentId)
      if (idx === -1) {
        throw new CommentServiceError(404, 'Comment not found.')
      }

      const current = normalizeReactionsMap(existing[idx].reactions)
      const previousEmoji = findUserReaction(current, handle)

      for (const key of ALLOWED_REACTION_EMOJIS) {
        if (current[key]) {
          current[key] = current[key].filter((u) => u !== handle)
          if (current[key].length === 0) {
            delete current[key]
          }
        }
      }

      let nextUserReaction: ReactionEmoji | null = null
      if (previousEmoji !== emoji) {
        current[emoji] = [...(current[emoji] ?? []), handle]
        nextUserReaction = emoji
      }

      const nextList = [...existing]
      nextList[idx] = {
        ...existing[idx],
        reactions: Object.keys(current).length > 0 ? current : undefined,
      }

      return {
        comments: nextList,
        commitMessage: `${nextUserReaction ? `React ${nextUserReaction}` : `Remove ${emoji} reaction`} on comment ${commentId} (${parent.contentType}/${parent.contentId})`,
        result: {
          commentId,
          reactions: current,
          userReaction: nextUserReaction,
        },
      }
    },
    resolveGitAuthor(user),
  )
}

/**
 * Toggles a top-level comment's resolved state (`> resolved: @user · YYYY-MM-DD HH:MM:SS`) atomically.
 * Replies cannot be resolved directly; they inherit their parent's resolved state.
 *
 * @param user - Authenticated user resolving or reopening the comment
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target top-level comment ID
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
    throw new CommentServiceError(403, 'Forbidden: cannot resolve comments on unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; comments cannot be resolved.')
  }

  return markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      const idx = existing.findIndex((c) => c.id === commentId)
      if (idx === -1) {
        throw new CommentServiceError(404, 'Comment not found.')
      }
      if (existing[idx].parentId) {
        throw new CommentServiceError(
          400,
          'Replies cannot be resolved directly; resolve the parent comment instead.',
        )
      }

      const currentlyResolved = Boolean(existing[idx].resolvedBy && existing[idx].resolvedAt)
      const isResolved = !currentlyResolved
      const resolvedBy = isResolved ? user.username.trim().toLowerCase() : undefined
      const resolvedAt = isResolved ? formatMountainTimestamp() : undefined

      const nextList = [...existing]
      nextList[idx] = {
        ...existing[idx],
        resolvedBy,
        resolvedAt,
      }

      return {
        comments: nextList,
        commitMessage: `${isResolved ? 'Resolve' : 'Reopen'} comment ${commentId} on ${parent.contentType}/${parent.contentId}`,
        result: {
          commentId,
          isResolved,
          resolvedBy,
          resolvedAt,
        },
      }
    },
    resolveGitAuthor(user),
  )
}
