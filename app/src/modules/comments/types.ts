/**
 * @file TypeScript domain models for recipeNeo's Markdown-backed Comments System.
 */

/** Curated set of 4 allowed comment reaction emojis (single-choice per user per comment). */
export const ALLOWED_REACTION_EMOJIS = ['👍', '❤️', '🎉', '👀'] as const

/** Allowed reaction emoji literal type. */
export type ReactionEmoji = (typeof ALLOWED_REACTION_EMOJIS)[number]

/** Maximum allowed character length for a single comment body (prevents disk/Git bloat). */
export const MAX_COMMENT_LENGTH = 5_000

/** Canonical persisted comment parsed from (or serialized to) `comments.md`. */
export interface CommentEntry {
  id: string
  /** Parent comment ID for 1-level replies (omitted on top-level comments). */
  parentId?: string
  timestamp: string
  author: string
  editedAt?: string
  bodyMarkdown: string
  mentions: string[]
  /** Map of emoji -> deduplicated lowercase usernames (each user holds at most one emoji). */
  reactions?: Record<string, string[]>
  resolvedBy?: string
  resolvedAt?: string
}

/** Enriched comment prepared for HTML rendering or REST JSON responses. */
export interface RenderedComment extends CommentEntry {
  authorDisplayName: string
  authorInitials: string
  authorAvatarUrl?: string | null
  isContentAuthor: boolean
  relativeTime: string
  isResolved: boolean
  isCollapsedResolved: boolean
  resolvedRelativeTime?: string
  reactions: Record<string, string[]>
  userReaction: ReactionEmoji | null
  bodyHtml: string
  canEdit: boolean
  canDelete: boolean
  needsAck: boolean
  eventId?: number
  acknowledgedBy: string[]
}

/** Grouped 2-level thread pairing a top-level comment with its ordered Level 2 replies. */
export interface CommentThread<T = RenderedComment> {
  parent: T
  replies: T[]
}

/** Result returned by an atomic `CommentStoreAdapter.mutate()` callback. */
export interface CommentMutationResult<T> {
  comments: CommentEntry[]
  commitMessage: string
  result: T
}

/** Pluggable storage adapter contract (`MarkdownCommentStore` today, `SqliteCommentStore` for future SQLite modules). */
export interface CommentStoreAdapter {
  list: (contentType: string, contentId: string) => CommentEntry[]
  saveAll: (
    contentType: string,
    contentId: string,
    comments: CommentEntry[],
    commitMessage: string,
    author?: { authorName?: string; authorEmail?: string },
  ) => Promise<void>
  mutate: <T>(
    contentType: string,
    contentId: string,
    mutator: (existing: CommentEntry[]) => CommentMutationResult<T>,
    author?: { authorName?: string; authorEmail?: string },
  ) => Promise<T>
}
