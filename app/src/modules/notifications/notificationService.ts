/**
 * @file Extensible Multi-Type Notification Service (`notification_events`, `user_notification_receipts`,
 * `user_notification_watermarks`, `user_muted_targets`, and `user_feed_tokens`).
 *
 * Supports broadcast events (e.g. all comments) with per-user read watermarks AND
 * targeted events (e.g. direct `@mentions`) requiring explicit acknowledgment (`requires_ack = 1`).
 */

import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { hashSessionToken, type UserRecord } from '@/auth/rbacService'
import { getDatabase } from '@/database/sqlite'
import { type AuthUser, canReadContentItem } from '@/guards/auth'

/** Supported notification event categories (extensible for Phase C modules). */
export type NotificationEventType =
  | 'comment'
  | 'confirmation'
  | 'task'
  | 'calendar'
  | 'content_updated'
  | 'system_alert'

/** Raw SQLite notification_events row. */
export interface NotificationEventRow {
  id: number
  guid: string | null
  event_type: NotificationEventType
  content_type: string
  content_id: string
  content_title: string
  scope_path: string
  item_status: string
  item_author: string
  ref_id: string
  actor_user_id: number | null
  actor_username: string
  excerpt: string
  target_url: string
  created_at: string
}

/** User-scoped notification item returned for `/notifications` and Atom feeds. */
export interface UserNotificationItem extends NotificationEventRow {
  requiresAck: boolean
  isAcked: boolean
  isUnread: boolean
  isMuted: boolean
}

/** Header Bell badge counts for a signed-in user. */
export interface NotificationCounts {
  needsAckCount: number
  unreadCount: number
  totalBadgeCount: number
}

/** Input payload for emitting a notification event. */
export interface EmitNotificationInput {
  eventType: NotificationEventType
  contentType: string
  contentId: string
  contentTitle: string
  scopePath: string
  itemStatus: string
  itemAuthor: string
  refId: string
  actorUserId?: number | null
  actorUsername: string
  excerpt: string
  targetUrl: string
  /** User IDs that were directly targeted (e.g. `@mentioned`) and must explicitly acknowledge. */
  requireAckUserIds?: number[]
}

/**
 * Emits a new notification event into SQLite and creates `requires_ack = 1` receipts
 * for any directly targeted users (excluding the actor).
 *
 * @param input - Event metadata
 * @param db - Optional SQLite database
 * @returns Inserted event ID
 */
export function emitNotificationEvent(
  input: EmitNotificationInput,
  db: Database = getDatabase(),
): number {
  const eventGuid = Bun.randomUUIDv7()
  const row = db
    .query<
      { id: number },
      [string, string, string, string, string, string, string, string, string, number | null, string, string, string]
    >(
      `INSERT INTO notification_events
       (guid, event_type, content_type, content_id, content_title, scope_path, item_status, item_author,
        ref_id, actor_user_id, actor_username, excerpt, target_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
    )
    .get(
      eventGuid,
      input.eventType,
      input.contentType,
      input.contentId,
      input.contentTitle,
      input.scopePath,
      input.itemStatus,
      input.itemAuthor,
      input.refId,
      input.actorUserId ?? null,
      input.actorUsername,
      input.excerpt,
      input.targetUrl,
    )

  if (!row) {
    throw new Error('Failed to insert notification event')
  }

  const allowSelfAck = input.eventType === 'confirmation'
  const targets = Array.from(new Set(input.requireAckUserIds || [])).filter(
    (uid) => uid > 0 && (allowSelfAck || uid !== input.actorUserId),
  )
  for (const uid of targets) {
    db.query(
      `INSERT OR IGNORE INTO user_notification_receipts (user_id, event_id, requires_ack)
       VALUES (?, ?, 1)`,
    ).run(uid, row.id)
  }

  return row.id
}

/**
 * Updates an existing comment notification event (excerpt + newly added `@mention` ack receipts)
 * when a comment is edited.
 *
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param refId - Comment ID
 * @param excerpt - Updated excerpt text
 * @param requireAckUserIds - Updated target user IDs
 * @param actorUserId - Editor user ID (excluded from self-mention)
 * @param db - Optional SQLite database
 */
export function syncNotificationEventEdit(
  contentType: string,
  contentId: string,
  refId: string,
  excerpt: string,
  requireAckUserIds: number[],
  actorUserId?: number | null,
  db: Database = getDatabase(),
): void {
  const row = db
    .query<{ id: number; event_type: string }, [string, string, string]>(
      `SELECT id, event_type FROM notification_events
       WHERE content_type = ? AND content_id = ? AND ref_id = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(contentType, contentId, refId)

  if (!row) {
    return
  }

  db.query('UPDATE notification_events SET excerpt = ? WHERE id = ?').run(excerpt, row.id)
  // Confirmations do not use body @mentions for ack receipts; signer receipts are managed explicitly
  if (row.event_type === 'confirmation') {
    return
  }
  for (const uid of Array.from(new Set(requireAckUserIds))) {
    if (uid > 0 && uid !== actorUserId) {
      db.query(
        `INSERT OR IGNORE INTO user_notification_receipts (user_id, event_id, requires_ack)
         VALUES (?, ?, 1)`,
      ).run(uid, row.id)
    }
  }
}

/**
 * Deletes notification events (and cascaded receipts) when a comment is deleted.
 *
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param refId - Comment ID
 * @param db - Optional SQLite database
 */
export function deleteNotificationEventsByRef(
  contentType: string,
  contentId: string,
  refId: string,
  db: Database = getDatabase(),
): void {
  db.query(
    `DELETE FROM notification_events
     WHERE content_type = ? AND content_id = ? AND ref_id = ?`,
  ).run(contentType, contentId, refId)
}

/**
 * Returns acknowledgment metadata (`eventId`, `needsAck`, `acknowledgedBy`) for all comments
 * on a content item, keyed by `ref_id` (comment ID).
 *
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param currentUserId - Viewing user ID (or 0/null)
 * @param db - Optional SQLite database
 * @returns Map keyed by comment ID
 */
export function getCommentAckMap(
  contentType: string,
  contentId: string,
  currentUserId?: number | null,
  db: Database = getDatabase(),
): Map<string, { eventId: number; needsAck: boolean; acknowledgedBy: string[] }> {
  const result = new Map<string, { eventId: number; needsAck: boolean; acknowledgedBy: string[] }>()
  const events = db
    .query<{ id: number; ref_id: string }, [string, string]>(
      `SELECT id, ref_id FROM notification_events
       WHERE content_type = ? AND content_id = ? AND event_type IN ('comment', 'confirmation')`,
    )
    .all(contentType, contentId)

  for (const ev of events) {
    const receipts = db
      .query<{ user_id: number; username: string; requires_ack: number; acked_at: string | null }, [number]>(
        `SELECT r.user_id, u.username, r.requires_ack, r.acked_at
         FROM user_notification_receipts r
         JOIN users u ON u.id = r.user_id
         WHERE r.event_id = ?`,
      )
      .all(ev.id)

    const acknowledgedBy = receipts
      .filter((r) => Boolean(r.acked_at))
      .map((r) => r.username)
      .sort()
    const needsAck = Boolean(
      currentUserId &&
        currentUserId > 0 &&
        receipts.some((r) => r.user_id === currentUserId && r.requires_ack === 1 && !r.acked_at),
    )
    result.set(ev.ref_id, { eventId: ev.id, needsAck, acknowledgedBy })
  }
  return result
}

/**
 * Resolves a user's visible notification items across tabs (`needs_ack`, `unread`, `read`, `all`),
 * applying Plone-Lite `canReadContentItem()` authorization, read watermarks, mute preferences,
 * and explicit `@mention` acknowledgment rules.
 *
 * @param user - Authenticated AuthUser
 * @param options - Filter tab, optional eventType/mention filter, and limit
 * @param db - Optional SQLite database
 * @returns Filtered UserNotificationItem array (newest first)
 */
export function listUserNotifications(
  user: AuthUser | null | undefined,
  options: {
    tab?: 'needs_ack' | 'unread' | 'read' | 'all'
    filterType?: string
    limit?: number
  } = {},
  db: Database = getDatabase(),
): UserNotificationItem[] {
  if (!user || user.id <= 0) {
    return []
  }

  const tab = options.tab || 'unread'
  const filterType = (options.filterType || '').trim().toLowerCase()
  const limit = Math.max(1, Math.min(200, options.limit ?? 100))

  const watermarks = new Map<string, number>()
  for (const row of db
    .query<{ category: string; last_read_event_id: number }, [number]>(
      'SELECT category, last_read_event_id FROM user_notification_watermarks WHERE user_id = ?',
    )
    .all(user.id)) {
    watermarks.set(row.category, row.last_read_event_id)
  }

  const receipts = new Map<number, { requires_ack: number; read_at: string | null; acked_at: string | null }>()
  for (const row of db
    .query<{ event_id: number; requires_ack: number; read_at: string | null; acked_at: string | null }, [number]>(
      'SELECT event_id, requires_ack, read_at, acked_at FROM user_notification_receipts WHERE user_id = ?',
    )
    .all(user.id)) {
    receipts.set(row.event_id, row)
  }

  const muted = new Set<string>()
  for (const row of db
    .query<{ content_type: string; content_id: string }, [number]>(
      'SELECT content_type, content_id FROM user_muted_targets WHERE user_id = ?',
    )
    .all(user.id)) {
    muted.add(`${row.content_type}:${row.content_id}`)
  }

  const rawEvents = db
    .query<NotificationEventRow, []>(
      `SELECT id, guid, event_type, content_type, content_id, content_title, scope_path,
              item_status, item_author, ref_id, actor_user_id, actor_username,
              excerpt, target_url, created_at
       FROM notification_events
       ORDER BY id DESC
       LIMIT 500`,
    )
    .all()

  // Lazily backfill permanent UUIDv7 guids for any pre-migration rows
  for (const ev of rawEvents) {
    if (!ev.guid) {
      const nextGuid = Bun.randomUUIDv7()
      db.query('UPDATE notification_events SET guid = ? WHERE id = ?').run(nextGuid, ev.id)
      ev.guid = nextGuid
    }
  }

  const items: UserNotificationItem[] = []
  for (const ev of rawEvents) {
    const receipt = receipts.get(ev.id)
    const requiresAck = receipt?.requires_ack === 1
    // Confirmations are targeted-only: never broadcast to unassigned users
    if (ev.event_type === 'confirmation' && !requiresAck) {
      continue
    }
    // Exclude user's own actions from their notification feed, except self-assigned confirmations
    if (ev.actor_user_id === user.id && !(ev.event_type === 'confirmation' && requiresAck)) {
      continue
    }
    // Enforce Plone-Lite scope & Draft/Archived visibility
    if (!canReadContentItem(user, ev.scope_path, ev.item_status, ev.item_author)) {
      continue
    }

    const isAcked = Boolean(receipt?.acked_at)
    const isMuted = muted.has(`${ev.content_type}:${ev.content_id}`)

    // Muted threads suppress broadcast notifications, but direct @mentions always break through
    if (isMuted && !requiresAck) {
      continue
    }

    const watermark = watermarks.get(ev.event_type) ?? 0
    const isMarkedReadByWatermark = ev.id <= watermark || Boolean(receipt?.read_at)
    // Direct @mentions remain unread until explicitly acknowledged!
    const isUnread = requiresAck ? !isAcked : !isMarkedReadByWatermark

    if (filterType === 'mention' && !(requiresAck && ev.event_type !== 'confirmation')) {
      continue
    }
    if (filterType && filterType !== 'mention' && filterType !== 'all' && ev.event_type !== filterType) {
      continue
    }

    if (tab === 'needs_ack' && !(requiresAck && !isAcked)) {
      continue
    }
    if (tab === 'unread' && !isUnread) {
      continue
    }
    if (tab === 'read' && isUnread) {
      continue
    }

    items.push({
      ...ev,
      requiresAck,
      isAcked,
      isUnread,
      isMuted,
    })

    if (items.length >= limit) {
      break
    }
  }

  return items
}

/**
 * Computes the header Bell badge counts (`needsAckCount`, `unreadCount`, `totalBadgeCount`).
 *
 * @param user - Authenticated AuthUser
 * @param db - Optional SQLite database
 * @returns NotificationCounts
 */
export function getUnreadCounts(
  user: AuthUser | null | undefined,
  db: Database = getDatabase(),
): NotificationCounts {
  if (!user || user.id <= 0) {
    return { needsAckCount: 0, unreadCount: 0, totalBadgeCount: 0 }
  }
  const unreadItems = listUserNotifications(user, { tab: 'unread', limit: 200 }, db)
  let needsAckCount = 0
  let generalUnread = 0
  for (const item of unreadItems) {
    if (item.requiresAck && !item.isAcked) {
      needsAckCount++
    } else {
      generalUnread++
    }
  }
  return {
    needsAckCount,
    unreadCount: generalUnread,
    totalBadgeCount: needsAckCount + generalUnread,
  }
}

/**
 * Checks whether a notification event is a `'confirmation'` event that must be confirmed on
 * the target content page rather than dismissed directly from `/notifications`.
 *
 * @param eventId - Notification event ID
 * @param db - Optional SQLite database
 * @returns True if the event is a confirmation event
 */
export function isConfirmationNotificationEvent(
  eventId: number,
  db: Database = getDatabase(),
): boolean {
  if (!Number.isInteger(eventId) || eventId <= 0) {
    return false
  }
  const row = db
    .query<{ event_type: string }, [number]>(
      'SELECT event_type FROM notification_events WHERE id = ?',
    )
    .get(eventId)
  return row?.event_type === 'confirmation'
}

/**
 * Explicitly acknowledges a notification event (such as a direct `@mention`) for `userId`.
 *
 * @param userId - User ID
 * @param eventId - Notification event ID
 * @param db - Optional SQLite database
 */
export function acknowledgeNotification(
  userId: number,
  eventId: number,
  db: Database = getDatabase(),
): void {
  if (userId <= 0 || !Number.isInteger(eventId)) {
    return
  }
  db.query(
    `INSERT INTO user_notification_receipts (user_id, event_id, requires_ack, read_at, acked_at)
     VALUES (?, ?, 1, datetime('now'), datetime('now'))
     ON CONFLICT(user_id, event_id) DO UPDATE SET
       read_at = COALESCE(read_at, datetime('now')),
       acked_at = datetime('now')`,
  ).run(userId, eventId)
}

/**
 * Acknowledges all notification events matching `(contentType, contentId, refId)` for `userId`.
 * Used when a user clicks Confirm on a Confirmation comment card to automatically clear the
 * urgent notification badge.
 *
 * @param userId - User ID
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param refId - Comment ID
 * @param db - Optional SQLite database
 */
export function acknowledgeNotificationByRef(
  userId: number,
  contentType: string,
  contentId: string,
  refId: string,
  db: Database = getDatabase(),
): void {
  if (userId <= 0 || !contentType || !contentId || !refId) {
    return
  }
  const events = db
    .query<{ id: number }, [string, string, string]>(
      `SELECT id FROM notification_events
       WHERE content_type = ? AND content_id = ? AND ref_id = ?`,
    )
    .all(contentType, contentId, refId)
  for (const ev of events) {
    acknowledgeNotification(userId, ev.id, db)
  }
}

/**
 * Deletes all unacknowledged `requires_ack = 1` receipts for a `(contentType, contentId, refId)`
 * event. Used when a Confirmation is manually resolved early so pending signers no longer see
 * urgent notifications.
 *
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param refId - Comment ID
 * @param db - Optional SQLite database
 */
export function clearPendingReceiptsByRef(
  contentType: string,
  contentId: string,
  refId: string,
  db: Database = getDatabase(),
): void {
  if (!contentType || !contentId || !refId) {
    return
  }
  const events = db
    .query<{ id: number }, [string, string, string]>(
      `SELECT id FROM notification_events
       WHERE content_type = ? AND content_id = ? AND ref_id = ?`,
    )
    .all(contentType, contentId, refId)
  for (const ev of events) {
    db.query(
      `DELETE FROM user_notification_receipts
       WHERE event_id = ? AND requires_ack = 1 AND acked_at IS NULL`,
    ).run(ev.id)
  }
}

/**
 * Synchronizes unacknowledged `requires_ack = 1` receipts for a Confirmation event so that
 * `pendingUserIds` have active urgent notifications and removed pending users have theirs cleared.
 * Already-acknowledged receipts are never removed.
 *
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param refId - Comment ID
 * @param pendingUserIds - Active user IDs who currently owe a confirmation
 * @param db - Optional SQLite database
 */
export function syncConfirmationReceipts(
  contentType: string,
  contentId: string,
  refId: string,
  pendingUserIds: number[],
  db: Database = getDatabase(),
): void {
  if (!contentType || !contentId || !refId) {
    return
  }
  const ev = db
    .query<{ id: number }, [string, string, string]>(
      `SELECT id FROM notification_events
       WHERE content_type = ? AND content_id = ? AND ref_id = ? AND event_type = 'confirmation'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(contentType, contentId, refId)
  if (!ev) {
    return
  }

  const desired = new Set(pendingUserIds.filter((uid) => Number.isInteger(uid) && uid > 0))
  const existingPending = db
    .query<{ user_id: number }, [number]>(
      `SELECT user_id FROM user_notification_receipts
       WHERE event_id = ? AND requires_ack = 1 AND acked_at IS NULL`,
    )
    .all(ev.id)

  for (const row of existingPending) {
    if (!desired.has(row.user_id)) {
      db.query(
        `DELETE FROM user_notification_receipts
         WHERE event_id = ? AND user_id = ? AND acked_at IS NULL`,
      ).run(ev.id, row.user_id)
    }
  }

  for (const uid of desired) {
    db.query(
      `INSERT OR IGNORE INTO user_notification_receipts (user_id, event_id, requires_ack)
       VALUES (?, ?, 1)`,
    ).run(uid, ev.id)
  }
}

/**
 * Advances a user's bulk read watermark for `category` (e.g. `'comment'`) to the latest event ID.
 * Direct `@mentions` (`requires_ack = 1`) are intentionally preserved until explicitly acknowledged.
 *
 * @param userId - User ID
 * @param category - Event category (default `'comment'`)
 * @param db - Optional SQLite database
 */
export function markCategoryRead(
  userId: number,
  category: NotificationEventType = 'comment',
  db: Database = getDatabase(),
): void {
  if (userId <= 0) {
    return
  }
  const latest = db
    .query<{ max_id: number | null }, [string]>(
      'SELECT MAX(id) AS max_id FROM notification_events WHERE event_type = ?',
    )
    .get(category)
  const maxId = latest?.max_id ?? 0
  db.query(
    `INSERT INTO user_notification_watermarks (user_id, category, last_read_event_id, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, category) DO UPDATE SET
       last_read_event_id = MAX(last_read_event_id, excluded.last_read_event_id),
       updated_at = datetime('now')`,
  ).run(userId, category, maxId)
}

/**
 * Checks whether a user has muted broadcast notifications for a content item.
 *
 * @param userId - User ID
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param db - Optional SQLite database
 * @returns True if muted
 */
export function isTargetMuted(
  userId: number,
  contentType: string,
  contentId: string,
  db: Database = getDatabase(),
): boolean {
  if (userId <= 0) {
    return false
  }
  const row = db
    .query<{ found: number }, [number, string, string]>(
      'SELECT 1 AS found FROM user_muted_targets WHERE user_id = ? AND content_type = ? AND content_id = ?',
    )
    .get(userId, contentType, contentId)
  return Boolean(row)
}

/**
 * Toggles mute state for a content item (returns the new `muted` boolean).
 *
 * @param userId - User ID
 * @param contentType - Content type ID
 * @param contentId - Content item ID
 * @param db - Optional SQLite database
 * @returns New muted state (`true` = muted, `false` = unmuted)
 */
export function toggleMuteTarget(
  userId: number,
  contentType: string,
  contentId: string,
  db: Database = getDatabase(),
): boolean {
  if (userId <= 0) {
    return false
  }
  if (isTargetMuted(userId, contentType, contentId, db)) {
    db.query(
      'DELETE FROM user_muted_targets WHERE user_id = ? AND content_type = ? AND content_id = ?',
    ).run(userId, contentType, contentId)
    return false
  }
  db.query(
    'INSERT OR IGNORE INTO user_muted_targets (user_id, content_type, content_id) VALUES (?, ?, ?)',
  ).run(userId, contentType, contentId)
  return true
}

/**
 * Generates (or rotates) a private per-user Atom/RSS feed token (`rs_feed_<64hex>`),
 * storing only its SHA-256 hash in SQLite.
 *
 * @param userId - User ID
 * @param db - Optional SQLite database
 * @returns Plaintext feed token (shown once on rotation)
 */
export function rotateUserFeedToken(userId: number, db: Database = getDatabase()): string {
  const rawToken = `rs_feed_${randomBytes(32).toString('hex')}`
  const tokenHash = hashSessionToken(rawToken)
  db.query(
    `INSERT INTO user_feed_tokens (user_id, token_hash, created_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       token_hash = excluded.token_hash,
       created_at = datetime('now')`,
  ).run(userId, tokenHash)
  return rawToken
}

/**
 * Revokes a user's private Atom/RSS feed token.
 *
 * @param userId - User ID
 * @param db - Optional SQLite database
 */
export function revokeUserFeedToken(userId: number, db: Database = getDatabase()): void {
  db.query('DELETE FROM user_feed_tokens WHERE user_id = ?').run(userId)
}

/**
 * Checks whether a user currently has an active Atom/RSS feed token configured.
 *
 * @param userId - User ID
 * @param db - Optional SQLite database
 * @returns True if a feed token exists
 */
export function hasUserFeedToken(userId: number, db: Database = getDatabase()): boolean {
  if (userId <= 0) {
    return false
  }
  const row = db
    .query<{ found: number }, [number]>('SELECT 1 AS found FROM user_feed_tokens WHERE user_id = ?')
    .get(userId)
  return Boolean(row)
}

/**
 * Resolves an active user from a private Atom/RSS feed token.
 *
 * @param rawToken - Plaintext feed token from URL
 * @param db - Optional SQLite database
 * @returns Active UserRecord or null
 */
export function getUserByFeedToken(
  rawToken: string,
  db: Database = getDatabase(),
): UserRecord | null {
  if (!rawToken || !rawToken.startsWith('rs_feed_')) {
    return null
  }
  const tokenHash = hashSessionToken(rawToken.trim())
  const row = db
    .query<UserRecord, [string]>(
      `SELECT u.id, u.username, u.email, u.display_name, u.is_active, u.allow_local_password, u.last_login_at, u.created_at
       FROM user_feed_tokens ft
       JOIN users u ON u.id = ft.user_id
       WHERE ft.token_hash = ? AND u.is_active = 1`,
    )
    .get(tokenHash)
  return row ?? null
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Checks whether a user's `last_login_at` timestamp is within `maxInactiveDays`.
 * When `maxInactiveDays <= 0`, freshness enforcement is disabled and returns `true`.
 *
 * @param lastLoginAt - SQLite UTC timestamp (`YYYY-MM-DD HH:MM:SS` or ISO string) or null
 * @param maxInactiveDays - Maximum allowed days since last interactive login
 * @param now - Optional reference date (defaults to current time)
 * @returns True if feed access is fresh, false if the user must sign in again
 */
export function isFeedLoginFresh(
  lastLoginAt: string | null | undefined,
  maxInactiveDays: number,
  now: Date = new Date(),
): boolean {
  if (maxInactiveDays <= 0) {
    return true
  }
  if (!lastLoginAt || !lastLoginAt.trim()) {
    return false
  }
  const normalized = lastLoginAt.includes('T')
    ? lastLoginAt
    : `${lastLoginAt.replace(' ', 'T')}Z`
  const parsed = Date.parse(normalized)
  if (!Number.isFinite(parsed)) {
    return false
  }
  const ageMs = now.getTime() - parsed
  return ageMs <= maxInactiveDays * 86_400_000
}

/**
 * Renders a `200 OK` Atom 1.0 feed containing a single deterministic re-authentication
 * notice entry when a user has not logged in within `FEED_MAX_INACTIVE_DAYS`.
 * Preserves the permanent token-free feed `<id>` and never mutates real notification GUIDs.
 *
 * @param user - Feed owner `{ id, username, lastLoginAt }`
 * @param loginUrl - Absolute login URL
 * @param feedSelfUrl - Full self URL of this Atom feed
 * @param maxInactiveDays - Configured inactivity window in days
 * @returns Valid Atom 1.0 XML string
 */
export function renderAtomReauthNoticeXml(
  user: { id: number; username: string; lastLoginAt?: string | null },
  loginUrl: string,
  feedSelfUrl: string,
  maxInactiveDays: number,
): string {
  const windowKey = (user.lastLoginAt || 'never').replace(/[^a-zA-Z0-9_-]/g, '_')
  const noticeId = `urn:recipeneo:feed-notice:reauth:${user.id}:${windowKey}`
  const updated =
    user.lastLoginAt && user.lastLoginAt.trim()
      ? new Date(
          user.lastLoginAt.includes('T')
            ? user.lastLoginAt
            : `${user.lastLoginAt.replace(' ', 'T')}Z`,
        ).toISOString()
      : new Date().toISOString()

  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>recipeNeo Notifications (${escapeXml(user.username)})</title>
  <id>urn:recipeneo:feed:notifications:${user.id}</id>
  <link href="${escapeXml(feedSelfUrl)}" rel="self" type="application/atom+xml" />
  <updated>${escapeXml(updated)}</updated>
  <entry>
    <id>${escapeXml(noticeId)}</id>
    <title>Action Required: Sign in to recipeNeo to resume your feed</title>
    <link href="${escapeXml(loginUrl)}" />
    <updated>${escapeXml(updated)}</updated>
    <author><name>recipeNeo</name></author>
    <summary type="text">Your private notification feed is paused because you have not signed in to recipeNeo in the last ${maxInactiveDays} day(s). Sign in to resume receiving notifications—your feed URL and item history remain unchanged.</summary>
  </entry>
</feed>
`
}

/**
 * Renders a user's scoped notifications as a valid Atom 1.0 XML feed (`application/atom+xml`).
 * Uses a permanent token-free feed `<id>` and immutable `urn:uuid:<guid>` entry IDs so
 * token rotation never resets the feed or resends items as new.
 *
 * @param user - Target user `{ id, username }`
 * @param items - Scoped UserNotificationItem list
 * @param origin - Site origin (e.g. `https://recipes.example.com`)
 * @param feedSelfUrl - Full self URL of this Atom feed
 * @returns Valid Atom 1.0 XML string
 */
export function renderAtomFeedXml(
  user: { id?: number; username: string },
  items: UserNotificationItem[],
  origin: string,
  feedSelfUrl: string,
): string {
  const updated = items[0]?.created_at
    ? new Date(`${items[0].created_at.replace(' ', 'T')}Z`).toISOString()
    : new Date().toISOString()
  const feedId =
    user.id && user.id > 0
      ? `urn:recipeneo:feed:notifications:${user.id}`
      : `urn:recipeneo:feed:notifications:${user.username}`

  const entriesXml = items
    .map((item) => {
      const link = item.target_url.startsWith('http') ? item.target_url : `${origin}${item.target_url}`
      const isoDate = new Date(`${item.created_at.replace(' ', 'T')}Z`).toISOString()
      const prefix =
        item.event_type === 'confirmation'
          ? '[Confirmation] '
          : item.requiresAck
            ? '[@Mention] '
            : ''
      const title = `${prefix}${item.actor_username} on ${item.content_title || item.content_id}`
      const entryId = item.guid ? `urn:uuid:${item.guid}` : `urn:recipeneo:notification:${item.id}`
      return `  <entry>
    <id>${escapeXml(entryId)}</id>
    <title>${escapeXml(title)}</title>
    <link href="${escapeXml(link)}" />
    <updated>${escapeXml(isoDate)}</updated>
    <author><name>${escapeXml(item.actor_username)}</name></author>
    <summary type="text">${escapeXml(item.excerpt)}</summary>
  </entry>`
    })
    .join('\n')

  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>recipeNeo Notifications (${escapeXml(user.username)})</title>
  <id>${escapeXml(feedId)}</id>
  <link href="${escapeXml(feedSelfUrl)}" rel="self" type="application/atom+xml" />
  <updated>${escapeXml(updated)}</updated>
${entriesXml}
</feed>
`
}
