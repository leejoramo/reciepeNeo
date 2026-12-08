/**
 * @file TypeScript domain models for recipeNeo's Markdown-backed Comments System.
 */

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
  thumbs?: string[]
  resolvedBy?: string
  resolvedAt?: string
}

/** Enriched comment prepared for HTML rendering or REST JSON responses. */
export interface RenderedComment extends CommentEntry {
  authorDisplayName: string
  authorInitials: string
  authorAvatarUrl?: string | null
  relativeTime: string
  isResolved: boolean
  isCollapsedResolved: boolean
  resolvedRelativeTime?: string
  thumbs: string[]
  hasThumbedUp: boolean
  bodyHtml: string
  canEdit: boolean
  canDelete: boolean
  needsAck: boolean
  eventId?: number
  acknowledgedBy: string[]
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
}
