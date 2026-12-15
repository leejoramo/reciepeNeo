/**
 * @file Per-user content view tracking (`user_content_views`) and configurable
 * homepage Updates lookback window (`system_settings.updates_lookback_days`).
 *
 * Powers the mutually exclusive homepage Updates sections:
 * 1. Actions (`Sign-Off`, `@mention`, `Multiple`) — cleared only when fulfilled
 * 2. New Comments — cleared when the user visits the document page
 * 3. New/Updated Content — cleared when the user visits the document page
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'

/** Default lookback window (days) for never-viewed content on the homepage Updates feed. */
export const DEFAULT_UPDATES_LOOKBACK_DAYS = 14

const LOOKBACK_SETTING_KEY = 'updates_lookback_days'

/** Latest comment activity summary for a single document from `notification_events`. */
export interface LatestDocumentComment {
  contentType: string
  contentId: string
  contentTitle: string
  targetUrl: string
  actorUsername: string
  excerpt: string
  createdAt: string
}

/**
 * Parses a SQLite UTC timestamp (`YYYY-MM-DD HH:MM:SS`) or ISO string into epoch milliseconds.
 *
 * @param raw - Timestamp string
 * @returns Epoch milliseconds, or `0` if invalid
 */
export function parseUtcTimestampMs(raw?: string | null): number {
  const trimmed = (raw || '').trim()
  if (!trimmed) {
    return 0
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Reads the configured homepage Updates lookback window in days (`updates_lookback_days`),
 * clamped to `[1, 365]` and defaulting to `14`.
 *
 * @param db - Optional SQLite database
 * @returns Lookback window in days
 */
export function getUpdatesLookbackDays(db: Database = getDatabase()): number {
  try {
    const row = db
      .query<{ value: string }, [string]>('SELECT value FROM system_settings WHERE key = ?')
      .get(LOOKBACK_SETTING_KEY)
    if (!row) {
      return DEFAULT_UPDATES_LOOKBACK_DAYS
    }
    const parsed = Number.parseInt(row.value, 10)
    if (!Number.isFinite(parsed) || parsed < 1) {
      return DEFAULT_UPDATES_LOOKBACK_DAYS
    }
    return Math.min(365, parsed)
  } catch {
    return DEFAULT_UPDATES_LOOKBACK_DAYS
  }
}

/**
 * Persists the homepage Updates lookback window in days (`updates_lookback_days`)
 * in `system_settings`, clamped to `[1, 365]`.
 *
 * @param days - Desired lookback window in days
 * @param db - Optional SQLite database
 * @returns Normalized stored value
 */
export function setUpdatesLookbackDays(
  days: number,
  db: Database = getDatabase(),
): number {
  const clamped = Math.max(1, Math.min(365, Math.round(days)))
  db.run(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    [LOOKBACK_SETTING_KEY, String(clamped)],
  )
  return clamped
}

/**
 * Records that `userId` has viewed `(contentType, contentId)` right now (UTC).
 * Safe no-op for synthetic/dev users (`userId <= 0`).
 *
 * @param userId - Authenticated user ID
 * @param contentType - Section/module ID (e.g. `'recipes'`, `'blog'`, `'policies'`)
 * @param contentId - Document content ID (e.g. `'breakfast/pancakes'`, `'2026/12/post'`)
 * @param db - Optional SQLite database
 */
export function recordUserContentView(
  userId: number | null | undefined,
  contentType: string,
  contentId: string,
  db: Database = getDatabase(),
): void {
  if (!userId || userId <= 0 || !contentType || !contentId) {
    return
  }
  const normType = contentType.trim().toLowerCase()
  const normId = contentId.trim()
  if (!normType || !normId) {
    return
  }
  try {
    const nowIso = new Date().toISOString()
    db.run(
      `INSERT INTO user_content_views (user_id, content_type, content_id, last_viewed_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, content_type, content_id) DO UPDATE SET
         last_viewed_at = excluded.last_viewed_at`,
      [userId, normType, normId, nowIso],
    )
  } catch {
    // Never block page rendering or saves if view tracking encounters a transient DB issue
  }
}

/**
 * Loads a map of `${content_type}:${content_id}` -> `last_viewed_at` (epoch ms) for `userId`.
 *
 * @param userId - Authenticated user ID
 * @param db - Optional SQLite database
 * @returns Map of normalized document key to last-viewed epoch ms
 */
export function getUserContentViewMap(
  userId: number | null | undefined,
  db: Database = getDatabase(),
): Map<string, number> {
  const map = new Map<string, number>()
  if (!userId || userId <= 0) {
    return map
  }
  try {
    const rows = db
      .query<{ content_type: string; content_id: string; last_viewed_at: string }, [number]>(
        `SELECT content_type, content_id, last_viewed_at
         FROM user_content_views
         WHERE user_id = ?`,
      )
      .all(userId)
    for (const row of rows) {
      const ms = parseUtcTimestampMs(row.last_viewed_at)
      if (ms > 0) {
        map.set(`${row.content_type.toLowerCase()}:${row.content_id}`, ms)
      }
    }
  } catch {
    // Fallback to empty map
  }
  return map
}

/**
 * Lists the most recent regular comment (`event_type = 'comment'`) per document within the
 * lookback window, ordered newest-first.
 *
 * @param lookbackDays - Number of days to look back
 * @param db - Optional SQLite database
 * @returns Array of `LatestDocumentComment` entries (at most one per document)
 */
export function listLatestDocumentComments(
  lookbackDays: number,
  db: Database = getDatabase(),
): LatestDocumentComment[] {
  const cutoffIso = new Date(Date.now() - lookbackDays * 86400 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')

  try {
    const rows = db
      .query<
        {
          content_type: string
          content_id: string
          content_title: string
          target_url: string
          actor_username: string
          excerpt: string | null
          created_at: string
        },
        [string]
      >(
        `SELECT content_type, content_id, content_title, target_url, actor_username, excerpt, created_at
         FROM notification_events
         WHERE event_type = 'comment'
           AND created_at >= ?
         ORDER BY created_at DESC, id DESC`,
      )
      .all(cutoffIso)

    const seen = new Set<string>()
    const results: LatestDocumentComment[] = []
    for (const row of rows) {
      const key = `${row.content_type.toLowerCase()}:${row.content_id}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      results.push({
        contentType: row.content_type.toLowerCase(),
        contentId: row.content_id,
        contentTitle: row.content_title || row.content_id,
        targetUrl: row.target_url,
        actorUsername: row.actor_username || '',
        excerpt: (row.excerpt || '').trim(),
        createdAt: row.created_at,
      })
    }
    return results
  } catch {
    return []
  }
}
