/**
 * @file Extensible Comment Type Registry (`CommentTypeRegistry`) for structured interactive
 * comment types (`comment`, `confirmation`, and future `poll` / `survey` / `choice` types).
 */

import type { Permission } from '@/guards/auth'
import type { NotificationEventType } from '@/modules/notifications/notificationService'
import { formatMountainTimestamp } from '@/utils/timeZone'
import type {
  CommentEntry,
  CommentResponseEntry,
  CommentResponseSummary,
} from './types'

/** Default comment type identifier when `· type:<kind>` is omitted in `comments.md`. */
export const DEFAULT_COMMENT_TYPE = 'comment'

/** Input passed to `CommentTypeDefinition.validateCreate()` when creating a typed comment. */
export interface CommentTypeCreateInput {
  /** Deduplicated lowercase usernames expanded from user/group/"All Active" selections. */
  assignedUsernames: string[]
  /** Optional type-specific payload for future interactive types (e.g. poll options). */
  payload?: Record<string, unknown>
}

/** Result returned by `CommentTypeDefinition.validateCreate()`. */
export interface CommentTypeCreateResult {
  responses?: CommentResponseEntry[]
}

/** Result returned by `CommentTypeDefinition.validateResponse()`. */
export interface CommentTypeResponseResult {
  ok: true
  responses: CommentResponseEntry[]
  allCompleted: boolean
  commitAction: string
}

/** Error result returned by `CommentTypeDefinition.validateResponse()` or `validateCreate()`. */
export interface CommentTypeValidationError {
  ok: false
  statusCode: number
  message: string
}

/** Pluggable contract for interactive comment types (confirmations, polls, surveys). */
export interface CommentTypeDefinition {
  /** Unique lowercase identifier persisted as `· type:<kind>` (omitted for `'comment'`). */
  type: string
  /** Human-readable label shown in the UI composer and card badges. */
  label: string
  /** Whether this type is restricted to top-level `##` comments (never Level 2 replies). */
  topLevelOnly: boolean
  /** Optional RBAC permission required to create this comment type (defaults to `'content:read'`). */
  requiredCreatePermission?: Permission
  /** Notification event category emitted when this comment type is created. */
  notificationEventType: NotificationEventType
  /** When true, completing all responses automatically resolves the thread. */
  autoResolveOnComplete: boolean
  /** When true, manual Resolve/Reopen is restricted to the comment creator and moderators/admins. */
  manualResolveRestrictedToAuthorOrMod: boolean
  /** Whether inline `@mentions` are parsed and rendered as mention pills (false for Confirmations). */
  allowMentions: boolean
  /** Whether emoji reactions are allowed on this comment type (false for Confirmations). */
  allowReactions: boolean
  /** When true, this comment type can only be created on `Published` items (disallowed on Drafts). */
  publishedOnly: boolean
  /** Validates creation inputs and produces initial `responses` rows if applicable. */
  validateCreate: (
    input: CommentTypeCreateInput,
  ) => ({ ok: true } & CommentTypeCreateResult) | CommentTypeValidationError
  /** Validates and applies a user's interactive response to an existing comment entry. */
  validateResponse?: (
    entry: CommentEntry,
    username: string,
    payload?: Record<string, unknown>,
    inactiveUsernames?: ReadonlySet<string>,
  ) => CommentTypeResponseResult | CommentTypeValidationError
  /** Returns true if `username` is currently eligible to submit a response on `entry`. */
  canUserRespond?: (entry: CommentEntry, username: string) => boolean
  /** Computes a compact progress summary for card badges and API responses. */
  summarizeResponses?: (
    responses: CommentResponseEntry[],
    inactiveUsernames?: ReadonlySet<string>,
  ) => CommentResponseSummary
}

const registry = new Map<string, CommentTypeDefinition>()

/**
 * Registers a comment type definition in the global `CommentTypeRegistry`.
 *
 * @param def - CommentTypeDefinition to register
 */
export function registerCommentType(def: CommentTypeDefinition): void {
  const key = def.type.trim().toLowerCase()
  registry.set(key, { ...def, type: key })
}

/**
 * Resolves a registered `CommentTypeDefinition` by type key.
 * Falls back to `'comment'` when `type` is undefined or empty.
 *
 * @param type - Optional comment type identifier
 * @returns Registered CommentTypeDefinition or null if unknown
 */
export function getCommentType(type?: string | null): CommentTypeDefinition | null {
  const key = (type || DEFAULT_COMMENT_TYPE).trim().toLowerCase()
  return registry.get(key) ?? null
}

/**
 * Lists all registered comment type definitions in registration order.
 *
 * @returns Array of CommentTypeDefinition
 */
export function listCommentTypes(): CommentTypeDefinition[] {
  return Array.from(registry.values())
}

/**
 * Summarizes confirmation responses into `{ total, completed, pending, allCompleted, label }`.
 * Deactivated (`inactiveUsernames`) users who are still `pending` are excluded from the required
 * count so they do not block 100% auto-resolution.
 *
 * @param responses - Confirmation response entries
 * @param inactiveUsernames - Optional set of deactivated lowercase usernames
 * @returns CommentResponseSummary
 */
export function summarizeConfirmationResponses(
  responses: CommentResponseEntry[],
  inactiveUsernames?: ReadonlySet<string>,
): CommentResponseSummary {
  const completed = responses.filter((r) => r.status === 'confirmed').length
  const activePending = responses.filter(
    (r) => r.status !== 'confirmed' && !inactiveUsernames?.has(r.username.toLowerCase()),
  ).length
  const total = completed + activePending
  const pending = activePending
  const allCompleted = total > 0 && pending === 0
  const label = allCompleted
    ? `All ${total} confirmed`
    : `${completed} / ${total} confirmed`
  return { total, completed, pending, allCompleted, label }
}

// ── Built-in Type 1: Standard Comment ──────────────────────────────────────────

registerCommentType({
  type: DEFAULT_COMMENT_TYPE,
  label: 'Comment',
  topLevelOnly: false,
  requiredCreatePermission: 'content:read',
  notificationEventType: 'comment',
  autoResolveOnComplete: false,
  manualResolveRestrictedToAuthorOrMod: false,
  allowMentions: true,
  allowReactions: true,
  publishedOnly: false,
  validateCreate: () => ({ ok: true }),
})

// ── Built-in Type 2: Confirmation Sign-Off ─────────────────────────────────────

registerCommentType({
  type: 'confirmation',
  label: 'Confirmation',
  topLevelOnly: true,
  // Any commenter can create today; swap to e.g. 'comments:moderate' later if needed.
  requiredCreatePermission: 'content:read',
  notificationEventType: 'confirmation',
  autoResolveOnComplete: true,
  manualResolveRestrictedToAuthorOrMod: true,
  allowMentions: false,
  allowReactions: false,
  publishedOnly: true,
  validateCreate: (input) => {
    const unique = Array.from(
      new Set(
        input.assignedUsernames
          .map((u) => u.trim().toLowerCase())
          .filter((u) => /^[a-z0-9][a-z0-9._-]{0,31}$/.test(u)),
      ),
    )
    if (unique.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        message: 'Select at least one active user or group with read access to confirm.',
      }
    }
    return {
      ok: true,
      responses: unique.map((username) => ({
        username,
        status: 'pending',
      })),
    }
  },
  canUserRespond: (entry, username) => {
    if (!username || !Array.isArray(entry.responses)) {
      return false
    }
    if (entry.resolvedBy && entry.resolvedAt) {
      return false
    }
    const lower = username.trim().toLowerCase()
    const row = entry.responses.find((r) => r.username.toLowerCase() === lower)
    return Boolean(row && row.status === 'pending')
  },
  validateResponse: (entry, username, _payload, inactiveUsernames) => {
    if (entry.resolvedBy && entry.resolvedAt) {
      return {
        ok: false,
        statusCode: 409,
        message: 'This confirmation is resolved and locked; reopen it to accept further sign-offs.',
      }
    }
    const lower = username.trim().toLowerCase()
    const existing = Array.isArray(entry.responses) ? entry.responses : []
    const idx = existing.findIndex((r) => r.username.toLowerCase() === lower)
    if (idx === -1) {
      return {
        ok: false,
        statusCode: 403,
        message: 'You are not listed as a required signer on this confirmation.',
      }
    }
    if (existing[idx].status === 'confirmed') {
      return {
        ok: false,
        statusCode: 409,
        message: 'You have already confirmed this comment.',
      }
    }

    const timestamp = formatMountainTimestamp()
    const nextResponses = existing.map((r, i) =>
      i === idx ? { username: r.username.toLowerCase(), status: 'confirmed', timestamp } : r,
    )
    const summary = summarizeConfirmationResponses(nextResponses, inactiveUsernames)
    return {
      ok: true,
      responses: nextResponses,
      allCompleted: summary.allCompleted,
      commitAction: `Confirm comment ${entry.id}`,
    }
  },
  summarizeResponses: summarizeConfirmationResponses,
})
