/**
 * @file Comments Service orchestrating `MarkdownCommentStore`, Plone-Lite content authorization,
 * `Archived` read-only locks, `@mention` resolution, `NotificationService` events, and audit logging.
 */

import type { Database } from 'bun:sqlite'
import { recordAuditEvent } from '@/auth/auditService'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import { getUserGrants } from '@/auth/rbacService'
import { buildAppUrl } from '@/config'
import { getBundleItem, listSectionItems } from '@/content/bundleStorage'
import { resolveGitAuthor } from '@/content/gitOperations'
import { listSections } from '@/content/sectionRegistry'
import { getDatabase } from '@/database/sqlite'
import {
  type AuthUser,
  canReadContentItem,
  getEffectiveRolesForContent,
  type Permission,
  scopeFor,
  userHasPermissionForScope,
} from '@/guards/auth'
import { recordUserContentView } from '@/modules/notifications/contentViewsService'
import {
  acknowledgeNotificationByRef,
  clearPendingReceiptsByRef,
  deleteNotificationEventsByRef,
  emitNotificationEvent,
  getCommentAckMap,
  getUnreadCounts,
  type NotificationCounts,
  syncConfirmationReceipts,
  syncNotificationEventEdit,
} from '@/modules/notifications/notificationService'
import {
  getStoredRecipe,
  listRecipeSummaries,
  updateRecipeCommentCount,
} from '@/modules/recipes/storage'
import {
  formatMountainTimestamp,
  formatRelativeMountainTime,
  isMountainTimestampOlderThanDays,
} from '@/utils/timeZone'
import { DEFAULT_COMMENT_TYPE, getCommentType } from './commentTypes'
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
  type RenderedCommentResponse,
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

/** Active user entry exposed for Confirmation / interactive comment recipient pickers. */
export interface AssignableUserTarget {
  id: number
  username: string
  displayName: string
  initials: string
  avatarUrl: string | null
}

/** Group entry with active member count and lowercase usernames for quick group selection. */
export interface AssignableGroupTarget {
  id: number
  name: string
  activeMemberCount: number
  memberUsernames: string[]
}

/** Combined active users and groups returned by `GET /api/comments/assignable-targets`. */
export interface AssignableTargetsResult {
  users: AssignableUserTarget[]
  groups: AssignableGroupTarget[]
}

/** Optional parameters for creating typed interactive comments (e.g. Confirmations). */
export interface AddCommentOptions {
  commentType?: string
  targetUsernames?: string[]
  targetGroupIds?: number[]
  allActiveUsers?: boolean
  payload?: Record<string, unknown>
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

/** Pluggable lister returning all commentable items with comments for cross-content overviews. */
export type CommentableContentLister = () => ParentContentInfo[]

const contentResolvers = new Map<string, CommentableContentResolver>()
const contentListers = new Map<string, CommentableContentLister>()

/**
 * Registers a content-type resolver (and optional lister for `/confirmations`) so any future CMS
 * module (Blog, Tasks, Policies) can opt into comments without modifying `commentsService.ts`.
 *
 * @param contentType - Module identifier (e.g. `'recipes'`, `'blog'`)
 * @param resolver - Function resolving `contentId` to `ParentContentInfo | null`
 * @param lister - Optional function listing items that currently have comments
 */
export function registerCommentableResolver(
  contentType: string,
  resolver: CommentableContentResolver,
  lister?: CommentableContentLister,
): void {
  const key = contentType.trim().toLowerCase()
  contentResolvers.set(key, resolver)
  if (lister) {
    contentListers.set(key, lister)
  }
}

registerCommentableResolver(
  'recipes',
  (contentId) => {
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
  },
  () =>
    listRecipeSummaries()
      .filter((s) => (s.commentCount ?? 0) > 0)
      .map((s) => {
        const status = s.status || 'Draft'
        return {
          contentType: 'recipes',
          contentId: s.id,
          title: s.title,
          scopePath: scopeFor('recipes', s.category, s.slug),
          status,
          author: s.author || '',
          isArchived: status.trim().toLowerCase() === 'archived',
          viewUrl: buildAppUrl(`/recipes/${s.id}`),
        }
      }),
)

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

function canUserRecordReadParent(
  userRow: { id: number; username: string; email?: string; display_name?: string },
  parent: ParentContentInfo,
  db: Database,
): boolean {
  const { groups, grants } = getUserGrants(userRow.id, db)
  const candidate: AuthUser = {
    id: userRow.id,
    username: userRow.username,
    email: userRow.email || '',
    displayName: userRow.display_name || userRow.username,
    groups,
    roles: Array.from(new Set(grants.map((g) => g.roleName))),
    permissions: new Set<Permission>(grants.flatMap((g) => g.permissions as Permission[])),
    grants,
  }
  return canReadContentItem(candidate, parent.scopePath, parent.status, parent.author)
}

/**
 * Lists active users (with avatar URLs and initials) and groups (with active member counts)
 * for Confirmation and future interactive comment recipient pickers. When `parent` is provided,
 * only active users who can read `parent` are returned (and group counts reflect readable members).
 *
 * @param db - Optional SQLite database
 * @param parent - Optional ParentContentInfo to filter by read permission
 * @returns AssignableTargetsResult containing eligible active users and non-empty groups
 */
export function listAssignableTargets(
  db: Database = getDatabase(),
  parent?: ParentContentInfo | null,
): AssignableTargetsResult {
  const userRows = db
    .query<
      { id: number; username: string; email: string; display_name: string; avatar_version: number },
      []
    >(
      `SELECT id, username, email, display_name, avatar_version
       FROM users
       WHERE is_active = 1
       ORDER BY lower(COALESCE(NULLIF(display_name, ''), username)), lower(username)`,
    )
    .all()

  const eligibleRows = parent
    ? userRows.filter((r) => canUserRecordReadParent(r, parent, db))
    : userRows
  const eligibleSet = new Set(eligibleRows.map((r) => r.username.toLowerCase()))

  const users: AssignableUserTarget[] = eligibleRows.map((r) => {
    const displayName = (r.display_name || r.username).trim()
    return {
      id: r.id,
      username: r.username.toLowerCase(),
      displayName,
      initials: getAuthorInitials(displayName, r.username),
      avatarUrl: buildUserAvatarUrl(r.id, r.avatar_version),
    }
  })

  const groupRows = db
    .query<{ id: number; name: string }, []>('SELECT id, name FROM groups ORDER BY lower(name)')
    .all()

  const memberRows = db
    .query<{ group_id: number; username: string }, []>(
      `SELECT ug.group_id, lower(u.username) AS username
       FROM user_groups ug
       JOIN users u ON u.id = ug.user_id
       WHERE u.is_active = 1
       ORDER BY lower(u.username)`,
    )
    .all()

  const membersByGroup = new Map<number, string[]>()
  for (const row of memberRows) {
    if (!eligibleSet.has(row.username)) {
      continue
    }
    const list = membersByGroup.get(row.group_id) ?? []
    list.push(row.username)
    membersByGroup.set(row.group_id, list)
  }

  const groups: AssignableGroupTarget[] = groupRows
    .map((g) => {
      const memberUsernames = membersByGroup.get(g.id) ?? []
      return {
        id: g.id,
        name: g.name,
        activeMemberCount: memberUsernames.length,
        memberUsernames,
      }
    })
    .filter((g) => g.activeMemberCount > 0)

  return { users, groups }
}

function expandAssignedUsernames(
  options: AddCommentOptions,
  db: Database,
  parent?: ParentContentInfo | null,
): string[] {
  const { users: eligibleUsers } = listAssignableTargets(db, parent)
  const eligibleSet = new Set(eligibleUsers.map((u) => u.username))

  if (options.allActiveUsers) {
    return Array.from(eligibleSet).sort()
  }

  const resolved = new Set<string>()
  if (Array.isArray(options.targetUsernames) && options.targetUsernames.length > 0) {
    for (const raw of options.targetUsernames) {
      const uname = raw.trim().toLowerCase()
      if (uname && eligibleSet.has(uname)) {
        resolved.add(uname)
      }
    }
  }

  if (Array.isArray(options.targetGroupIds) && options.targetGroupIds.length > 0) {
    for (const gid of options.targetGroupIds) {
      if (!Number.isInteger(gid) || gid <= 0) {
        continue
      }
      const rows = db
        .query<{ username: string }, [number]>(
          `SELECT lower(u.username) AS username
           FROM user_groups ug
           JOIN users u ON u.id = ug.user_id
           WHERE ug.group_id = ? AND u.is_active = 1`,
        )
        .all(gid)
      for (const r of rows) {
        if (eligibleSet.has(r.username)) {
          resolved.add(r.username)
        }
      }
    }
  }

  return Array.from(resolved).sort()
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
 * Loads parent content metadata for a `(contentType, contentId)` pair via registered resolvers,
 * falling back dynamically to any discovered section in `SectionRegistry` + `BundleStorage`.
 *
 * @param contentType - Section / module ID (e.g. `'recipes'`, `'blog'`, `'policies'`)
 * @param contentId - Relative bundle path (arbitrary depth)
 * @returns ParentContentInfo or null if not found
 */
export function resolveParentContent(
  contentType: string,
  contentId: string,
): ParentContentInfo | null {
  const cleanType = contentType.trim().toLowerCase()
  const resolver = contentResolvers.get(cleanType)
  if (resolver) {
    return resolver(contentId)
  }
  const item = getBundleItem(cleanType, contentId)
  if (!item) {
    return null
  }
  return {
    contentType: item.sectionId,
    contentId: item.contentId,
    title: item.title,
    scopePath: item.scopePath,
    status: item.status,
    author: item.author,
    isArchived: item.status.trim().toLowerCase() === 'archived',
    viewUrl: buildAppUrl(item.pathUrl),
  }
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
      .query<
        { id: number; username: string; display_name: string; avatar_version: number; is_active: number },
        []
      >('SELECT id, username, display_name, avatar_version, is_active FROM users')
      .all()
    for (const r of rows) {
      const displayName = (r.display_name || r.username).trim()
      map.set(r.username.toLowerCase(), {
        displayName,
        avatarUrl: buildUserAvatarUrl(r.id, r.avatar_version),
        initials: getAuthorInitials(displayName, r.username),
        isActive: r.is_active === 1,
      })
    }
  } catch {
    // Fallback to username if users table is unavailable
  }
  return map
}

function getInactiveUsernameSet(profileMap?: ReadonlyMap<string, MentionUserProfile>): Set<string> {
  const inactive = new Set<string>()
  if (!profileMap) {
    return inactive
  }
  for (const [uname, profile] of profileMap.entries()) {
    if (profile.isActive === false) {
      inactive.add(uname)
    }
  }
  return inactive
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
  const typeDef = getCommentType(entry.commentType) ?? getCommentType(DEFAULT_COMMENT_TYPE)!
  const commentType = entry.parentId ? DEFAULT_COMMENT_TYPE : typeDef.type

  const rawResponses = !entry.parentId && Array.isArray(entry.responses) ? entry.responses : []
  const inactiveUsers = getInactiveUsernameSet(opts.mentionProfiles)
  const renderedResponses: RenderedCommentResponse[] | undefined =
    rawResponses.length > 0
      ? rawResponses.map((r) => {
          const lower = r.username.toLowerCase()
          const profile = opts.mentionProfiles?.get(lower)
          const displayName = profile?.displayName || lower
          return {
            username: lower,
            displayName,
            initials: profile?.initials || getAuthorInitials(displayName, lower),
            avatarUrl: profile?.avatarUrl ?? null,
            isActive: profile?.isActive !== false,
            status: r.status,
            ...(r.timestamp
              ? {
                  timestamp: r.timestamp,
                  relativeTime: formatRelativeMountainTime(r.timestamp),
                }
              : {}),
          }
        })
      : undefined

  const responseSummary =
    rawResponses.length > 0 && typeDef.summarizeResponses
      ? typeDef.summarizeResponses(rawResponses, inactiveUsers)
      : undefined

  const viewerResponse =
    opts.viewerUsername && rawResponses.length > 0
      ? rawResponses.find((r) => r.username.toLowerCase() === opts.viewerUsername)
      : undefined
  const canRespond =
    !opts.parent.isArchived &&
    !entry.parentId &&
    !isResolved &&
    Boolean(typeDef.canUserRespond?.(entry, opts.viewerUsername))
  const canResolve =
    !opts.parent.isArchived &&
    !entry.parentId &&
    (!typeDef.manualResolveRestrictedToAuthorOrMod || isAuthor || opts.canModerate)
  const canManageSigners =
    !opts.parent.isArchived &&
    !entry.parentId &&
    commentType === 'confirmation' &&
    !isResolved &&
    (isAuthor || opts.canModerate)

  const { responses: _rawEntryResponses, ...entryBase } = entry

  return {
    ...entryBase,
    commentType,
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
    reactions: typeDef.allowReactions ? reactions : {},
    userReaction: typeDef.allowReactions ? findUserReaction(reactions, opts.viewerUsername) : null,
    ...(renderedResponses ? { responses: renderedResponses } : {}),
    ...(responseSummary ? { responseSummary } : {}),
    canRespond,
    userResponseStatus: viewerResponse?.status ?? null,
    canResolve,
    canManageSigners,
    allowReactions: typeDef.allowReactions,
    bodyHtml: renderCommentHtml(entry.bodyMarkdown, opts.mentionProfiles, {
      disableMentions: !typeDef.allowMentions,
      ackedUsernames: new Set((opts.ackInfo?.acknowledgedBy ?? []).map((u) => u.toLowerCase())),
      authorUsername: entry.author,
    }),
    canEdit: !opts.parent.isArchived && isAuthor,
    canDelete: !opts.parent.isArchived && (isAuthor || opts.canModerate),
    // Confirmations use their dedicated Confirm button rather than the @mention Acknowledge button
    needsAck: commentType === 'confirmation' ? false : Boolean(opts.ackInfo?.needsAck),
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
 * Adds a new top-level comment (standard or typed, such as `confirmation`) or 1-level reply
 * atomically inside `withRepoLock()`, updates the O(1) index count, and emits a
 * `NotificationService` event.
 *
 * @param user - Commenting AuthUser
 * @param parent - Resolved ParentContentInfo
 * @param rawBodyMarkdown - Raw comment Markdown
 * @param db - Optional SQLite database
 * @param parentCommentId - Optional top-level comment ID when posting a 1-level reply
 * @param options - Optional typed comment options (e.g. `commentType: 'confirmation'` & targets)
 * @returns Newly created RenderedComment
 */
export async function addComment(
  user: AuthUser,
  parent: ParentContentInfo,
  rawBodyMarkdown: string,
  db: Database = getDatabase(),
  parentCommentId?: string,
  options?: AddCommentOptions,
): Promise<RenderedComment> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new CommentServiceError(403, 'Forbidden: cannot comment on unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; comments are locked.')
  }

  const cleaned = validateCommentBody(rawBodyMarkdown)
  const trimmedParentId = parentCommentId?.trim() || undefined

  const typeDef = getCommentType(options?.commentType)
  if (!typeDef) {
    throw new CommentServiceError(400, `Unsupported comment type: "${options?.commentType}"`)
  }
  if (
    typeDef.requiredCreatePermission &&
    typeDef.requiredCreatePermission !== 'content:read' &&
    !userHasPermissionForScope(user, typeDef.requiredCreatePermission, parent.scopePath)
  ) {
    throw new CommentServiceError(
      403,
      `Forbidden: missing permission to create ${typeDef.label.toLowerCase()} comments.`,
    )
  }
  if (typeDef.topLevelOnly && trimmedParentId) {
    throw new CommentServiceError(
      400,
      `${typeDef.label} comments can only be posted at the top level.`,
    )
  }
  if (typeDef.publishedOnly && parent.status.trim().toLowerCase() !== 'published') {
    throw new CommentServiceError(
      409,
      `${typeDef.label} comments can only be created on Published items.`,
    )
  }

  const assignedUsernames =
    typeDef.type !== DEFAULT_COMMENT_TYPE && options
      ? expandAssignedUsernames(options, db, parent)
      : []
  const createValidation = typeDef.validateCreate({
    assignedUsernames,
    payload: options?.payload,
  })
  if (!createValidation.ok) {
    throw new CommentServiceError(createValidation.statusCode, createValidation.message)
  }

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
        ...(typeDef.type !== DEFAULT_COMMENT_TYPE ? { commentType: typeDef.type } : {}),
        timestamp: formatMountainTimestamp(),
        author: user.username.toLowerCase(),
        bodyMarkdown: cleaned,
        mentions: typeDef.allowMentions ? extractMentions(cleaned) : [],
        ...(createValidation.responses && createValidation.responses.length > 0
          ? { responses: createValidation.responses }
          : {}),
      }
      const next = [...existing, entry]
      return {
        comments: next,
        commitMessage:
          typeDef.type === DEFAULT_COMMENT_TYPE
            ? `Add comment on ${parent.contentType}/${parent.contentId}`
            : `Add ${typeDef.type} comment on ${parent.contentType}/${parent.contentId}`,
        result: { newEntry: entry, totalCount: next.length },
      }
    },
    resolveGitAuthor(user),
  )

  if (parent.contentType === 'recipes') {
    updateRecipeCommentCount(parent.contentId, totalCount)
  }

  // Confirmations target assigned signers exclusively; regular comments target body @mentions
  const ackTargetUsernames =
    typeDef.notificationEventType === 'confirmation'
      ? assignedUsernames
      : typeDef.allowMentions
        ? newEntry.mentions
        : []
  const requireAckUserIds = resolveMentionedUserIds(ackTargetUsernames, db)
  recordUserContentView(user.id, parent.contentType, parent.contentId, db)
  const eventId = emitNotificationEvent(
    {
      eventType: typeDef.notificationEventType,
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
      requireAckUserIds,
    },
    db,
  )

  const needProfiles =
    newEntry.mentions.length > 0 || (newEntry.responses && newEntry.responses.length > 0)
  const profileMap = needProfiles ? loadUserProfileMap(db) : undefined
  return toRenderedComment(newEntry, {
    parent,
    viewerUsername: user.username.toLowerCase(),
    canModerate: isModeratorOnScope(user, parent.scopePath),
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

      const editTypeDef = getCommentType(existing[idx].commentType)
      const nextEntry: CommentEntry = {
        ...existing[idx],
        editedAt: formatMountainTimestamp(),
        bodyMarkdown: cleaned,
        mentions: editTypeDef?.allowMentions === false ? [] : extractMentions(cleaned),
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
  const needProfiles =
    updatedEntry.mentions.length > 0 ||
    (updatedEntry.responses && updatedEntry.responses.length > 0)
  const profileMap = needProfiles ? loadUserProfileMap(db) : undefined
  return toRenderedComment(updatedEntry, {
    parent,
    viewerUsername: user.username.toLowerCase(),
    canModerate: isModeratorOnScope(user, parent.scopePath),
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
      const reactTypeDef = getCommentType(existing[idx].commentType)
      if (reactTypeDef && !reactTypeDef.allowReactions) {
        throw new CommentServiceError(
          400,
          `Reactions are not enabled on ${reactTypeDef.label} comments.`,
        )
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
 * For interactive types with `manualResolveRestrictedToAuthorOrMod` (e.g. Confirmations),
 * manual Resolve/Reopen is restricted to the comment creator and moderators/admins.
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
  db: Database = getDatabase(),
): Promise<{
  commentId: string
  isResolved: boolean
  resolvedBy?: string
  resolvedAt?: string
  counts?: NotificationCounts
}> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new CommentServiceError(403, 'Forbidden: cannot resolve comments on unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; comments cannot be resolved.')
  }

  const canModerate = isModeratorOnScope(user, parent.scopePath)
  const handle = user.username.trim().toLowerCase()

  const outcome = await markdownCommentStore.mutate(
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

      const typeDef = getCommentType(existing[idx].commentType)
      if (
        typeDef?.manualResolveRestrictedToAuthorOrMod &&
        existing[idx].author.toLowerCase() !== handle &&
        !canModerate
      ) {
        throw new CommentServiceError(
          403,
          `Only the creator or an administrator can manually resolve or reopen a ${typeDef.label}.`,
        )
      }

      const currentlyResolved = Boolean(existing[idx].resolvedBy && existing[idx].resolvedAt)
      const isResolved = !currentlyResolved
      const resolvedBy = isResolved ? handle : undefined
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
          commentType: existing[idx].commentType,
          responses: existing[idx].responses ?? [],
        },
      }
    },
    resolveGitAuthor(user),
  )

  if (outcome.commentType === 'confirmation') {
    if (outcome.isResolved) {
      clearPendingReceiptsByRef(parent.contentType, parent.contentId, commentId, db)
    } else {
      const pendingUsernames = outcome.responses
        .filter((r) => r.status !== 'confirmed')
        .map((r) => r.username)
      const pendingIds = resolveMentionedUserIds(pendingUsernames, db)
      syncConfirmationReceipts(parent.contentType, parent.contentId, commentId, pendingIds, db)
    }
  }

  return {
    commentId: outcome.commentId,
    isResolved: outcome.isResolved,
    resolvedBy: outcome.resolvedBy,
    resolvedAt: outcome.resolvedAt,
    counts: getUnreadCounts(user, db),
  }
}

/**
 * Updates the required signer list on an open Confirmation comment (creator or moderator/admin only).
 * Already-confirmed signers are always preserved; newly added readable active users receive urgent
 * notifications, and removed pending users have their pending notifications cleared.
 * Auto-resolves if all remaining active signers are already confirmed.
 *
 * @param user - Updating AuthUser (creator or moderator/admin)
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target Confirmation comment ID
 * @param options - Desired target users, groups, or `allActiveUsers`
 * @param db - Optional SQLite database
 * @returns Updated RenderedComment and refreshed NotificationCounts
 */
export async function updateConfirmationSigners(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
  options: AddCommentOptions,
  db: Database = getDatabase(),
): Promise<{ comment: RenderedComment; counts: NotificationCounts }> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new CommentServiceError(403, 'Forbidden: cannot modify comments on unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; signers cannot be edited.')
  }

  const canModerate = isModeratorOnScope(user, parent.scopePath)
  const handle = user.username.trim().toLowerCase()
  const desiredUsernames = expandAssignedUsernames(options, db, parent)
  const profileMap = loadUserProfileMap(db)
  const inactiveUsers = getInactiveUsernameSet(profileMap)

  const updatedEntry = await markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      const idx = existing.findIndex((c) => c.id === commentId)
      if (idx === -1) {
        throw new CommentServiceError(404, 'Comment not found.')
      }
      const target = existing[idx]
      if (target.parentId || target.commentType !== 'confirmation') {
        throw new CommentServiceError(400, 'Signers can only be managed on Confirmation comments.')
      }
      if (target.author.toLowerCase() !== handle && !canModerate) {
        throw new CommentServiceError(
          403,
          'Only the creator or an administrator can manage signers on this Confirmation.',
        )
      }
      if (target.resolvedBy && target.resolvedAt) {
        throw new CommentServiceError(
          409,
          'Cannot edit signers on a resolved Confirmation; reopen it first.',
        )
      }

      const prevResponses = Array.isArray(target.responses) ? target.responses : []
      const confirmedMap = new Map<string, { username: string; status: string; timestamp?: string }>()
      for (const r of prevResponses) {
        if (r.status === 'confirmed') {
          confirmedMap.set(r.username.toLowerCase(), r)
        }
      }

      const nextUsernames = new Set<string>([...confirmedMap.keys(), ...desiredUsernames])
      if (nextUsernames.size === 0) {
        throw new CommentServiceError(
          400,
          'A Confirmation must have at least one assigned signer.',
        )
      }

      const nextResponses = Array.from(nextUsernames)
        .sort()
        .map((uname) => confirmedMap.get(uname) ?? { username: uname, status: 'pending' })

      const typeDef = getCommentType('confirmation')
      const summary = typeDef?.summarizeResponses?.(nextResponses, inactiveUsers)
      const shouldAutoResolve = Boolean(summary?.allCompleted)
      const resolvedBy = shouldAutoResolve ? handle : undefined
      const resolvedAt = shouldAutoResolve ? formatMountainTimestamp() : undefined

      const nextEntry: CommentEntry = {
        ...target,
        responses: nextResponses,
        ...(resolvedBy && resolvedAt ? { resolvedBy, resolvedAt } : {}),
      }
      const nextList = [...existing]
      nextList[idx] = nextEntry
      return {
        comments: nextList,
        commitMessage: `Update signers on confirmation ${commentId} (${parent.contentType}/${parent.contentId})`,
        result: nextEntry,
      }
    },
    resolveGitAuthor(user),
  )

  const pendingUsernames = (updatedEntry.responses ?? [])
    .filter((r) => r.status !== 'confirmed')
    .map((r) => r.username)
  const pendingIds = resolveMentionedUserIds(pendingUsernames, db)
  if (updatedEntry.resolvedBy && updatedEntry.resolvedAt) {
    clearPendingReceiptsByRef(parent.contentType, parent.contentId, commentId, db)
  } else {
    syncConfirmationReceipts(parent.contentType, parent.contentId, commentId, pendingIds, db)
  }

  const authorProfile = profileMap.get(updatedEntry.author.toLowerCase())
  const ackMap = getCommentAckMap(parent.contentType, parent.contentId, user.id, db)

  return {
    comment: toRenderedComment(updatedEntry, {
      parent,
      viewerUsername: handle,
      canModerate,
      authorDisplayName: authorProfile?.displayName || updatedEntry.author,
      authorAvatarUrl: authorProfile?.avatarUrl ?? null,
      mentionProfiles: profileMap,
      ackInfo: ackMap.get(commentId),
    }),
    counts: getUnreadCounts(user, db),
  }
}

/** Cross-document Confirmation item returned for the `/confirmations` overview page. */
export interface ConfirmationOverviewItem {
  parent: ParentContentInfo
  comment: RenderedComment
  targetUrl: string
}

/**
 * Lists all Confirmation comments across registered commentable modules that `user` can read,
 * partitioned into `needsMyConfirmation`, `open`, and `resolved` (newest first).
 *
 * @param user - Viewing AuthUser
 * @param db - Optional SQLite database
 * @returns Partitioned ConfirmationOverviewItem buckets
 */
export function listAllConfirmationsForUser(
  user: AuthUser | null | undefined,
  db: Database = getDatabase(),
): {
  needsMyConfirmation: ConfirmationOverviewItem[]
  open: ConfirmationOverviewItem[]
  resolved: ConfirmationOverviewItem[]
} {
  const needsMyConfirmation: ConfirmationOverviewItem[] = []
  const open: ConfirmationOverviewItem[] = []
  const resolved: ConfirmationOverviewItem[] = []
  if (!user) {
    return { needsMyConfirmation, open, resolved }
  }

  const profileMap = loadUserProfileMap(db)
  const viewerUsername = user.username.trim().toLowerCase()

  const visitedSections = new Set<string>()
  const allParents: ParentContentInfo[] = []
  for (const [sectionKey, lister] of contentListers.entries()) {
    visitedSections.add(sectionKey)
    allParents.push(...lister())
  }
  for (const section of listSections()) {
    if (visitedSections.has(section.sectionId)) {
      continue
    }
    for (const item of listSectionItems(section.sectionId)) {
      if (item.commentCount <= 0) {
        continue
      }
      allParents.push({
        contentType: item.sectionId,
        contentId: item.contentId,
        title: item.title,
        scopePath: item.scopePath,
        status: item.status,
        author: item.author,
        isArchived: item.status.trim().toLowerCase() === 'archived',
        viewUrl: buildAppUrl(item.pathUrl),
      })
    }
  }

  for (const parent of allParents) {
      if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
        continue
      }
      const entries = markdownCommentStore.list(parent.contentType, parent.contentId)
      const confirmations = entries.filter(
        (e) => !e.parentId && e.commentType === 'confirmation',
      )
      if (confirmations.length === 0) {
        continue
      }
      const canModerate = isModeratorOnScope(user, parent.scopePath)
      for (const entry of confirmations) {
        const authorProfile = profileMap.get(entry.author.toLowerCase())
        const rendered = toRenderedComment(entry, {
          parent,
          viewerUsername,
          canModerate,
          authorDisplayName: authorProfile?.displayName || entry.author,
          authorAvatarUrl: authorProfile?.avatarUrl ?? null,
          mentionProfiles: profileMap,
        })
        const item: ConfirmationOverviewItem = {
          parent,
          comment: rendered,
          targetUrl: `${parent.viewUrl}#comment-${rendered.id}`,
        }
        if (rendered.isResolved) {
          resolved.push(item)
        } else {
          open.push(item)
          if (rendered.canRespond) {
            needsMyConfirmation.push(item)
          }
        }
      }
    }

  const byNewest = (a: ConfirmationOverviewItem, b: ConfirmationOverviewItem) =>
    b.comment.timestamp.localeCompare(a.comment.timestamp)
  needsMyConfirmation.sort(byNewest)
  open.sort(byNewest)
  resolved.sort(byNewest)

  return { needsMyConfirmation, open, resolved }
}

/**
 * Records a user's structured response on an interactive comment (such as clicking Confirm on a
 * Confirmation comment), auto-resolving the thread when 100% of required responses complete and
 * automatically acknowledging the user's corresponding urgent notification.
 *
 * @param user - Responding AuthUser
 * @param parent - Resolved ParentContentInfo
 * @param commentId - Target top-level comment ID
 * @param payload - Optional type-specific response payload
 * @param db - Optional SQLite database
 * @returns Updated RenderedComment and refreshed NotificationCounts
 */
export async function submitCommentResponse(
  user: AuthUser,
  parent: ParentContentInfo,
  commentId: string,
  payload?: Record<string, unknown>,
  db: Database = getDatabase(),
): Promise<{ comment: RenderedComment; counts: NotificationCounts }> {
  if (!canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    throw new CommentServiceError(403, 'Forbidden: cannot respond to unreadable content.')
  }
  if (parent.isArchived) {
    throw new CommentServiceError(409, 'Archived content is read-only; responses are locked.')
  }

  const handle = user.username.trim().toLowerCase()
  const profileMap = loadUserProfileMap(db)
  const inactiveUsers = getInactiveUsernameSet(profileMap)

  const updatedEntry = await markdownCommentStore.mutate(
    parent.contentType,
    parent.contentId,
    (existing) => {
      const idx = existing.findIndex((c) => c.id === commentId)
      if (idx === -1) {
        throw new CommentServiceError(404, 'Comment not found.')
      }
      if (existing[idx].parentId) {
        throw new CommentServiceError(400, 'Replies do not accept structured responses.')
      }

      const typeDef = getCommentType(existing[idx].commentType)
      if (!typeDef || !typeDef.validateResponse) {
        throw new CommentServiceError(400, 'This comment does not accept interactive responses.')
      }

      const outcome = typeDef.validateResponse(existing[idx], handle, payload, inactiveUsers)
      if (!outcome.ok) {
        throw new CommentServiceError(outcome.statusCode, outcome.message)
      }

      const alreadyResolved = Boolean(existing[idx].resolvedBy && existing[idx].resolvedAt)
      const shouldAutoResolve =
        typeDef.autoResolveOnComplete && outcome.allCompleted && !alreadyResolved
      const resolvedBy = shouldAutoResolve ? handle : existing[idx].resolvedBy
      const resolvedAt = shouldAutoResolve ? formatMountainTimestamp() : existing[idx].resolvedAt

      const nextEntry: CommentEntry = {
        ...existing[idx],
        responses: outcome.responses,
        ...(resolvedBy && resolvedAt ? { resolvedBy, resolvedAt } : {}),
      }
      const nextList = [...existing]
      nextList[idx] = nextEntry

      return {
        comments: nextList,
        commitMessage: `${outcome.commitAction} on ${parent.contentType}/${parent.contentId}`,
        result: nextEntry,
      }
    },
    resolveGitAuthor(user),
  )

  if (user.id > 0) {
    acknowledgeNotificationByRef(user.id, parent.contentType, parent.contentId, commentId, db)
  }

  const authorProfile = profileMap.get(updatedEntry.author.toLowerCase())
  const ackMap = getCommentAckMap(parent.contentType, parent.contentId, user.id, db)

  return {
    comment: toRenderedComment(updatedEntry, {
      parent,
      viewerUsername: handle,
      canModerate: isModeratorOnScope(user, parent.scopePath),
      authorDisplayName: authorProfile?.displayName || updatedEntry.author,
      authorAvatarUrl: authorProfile?.avatarUrl ?? null,
      mentionProfiles: profileMap,
      ackInfo: ackMap.get(commentId),
    }),
    counts: getUnreadCounts(user, db),
  }
}
