/**
 * @file Persistent SQLite security & administrative audit log service (`audit_logs`).
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'

/** Stored audit log entry returned for administrative inspection. */
export interface AuditLogRecord {
  id: number
  actor_user_id: number | null
  actor_username: string
  event_type: string
  target: string
  ip_address: string
  details_json: string
  created_at: string
}

/** Input payload for recording a security or RBAC audit event. */
export interface RecordAuditEventInput {
  actorUserId?: number | null
  actorUsername?: string
  eventType: string
  target?: string
  ipAddress?: string
  details?: Record<string, unknown>
}

/**
 * Persists a security or administrative audit event into SQLite `audit_logs`.
 *
 * @param input - Audit event metadata
 * @param db - Optional SQLite database instance
 */
export function recordAuditEvent(
  input: RecordAuditEventInput,
  db: Database = getDatabase(),
): void {
  const detailsJson = input.details ? JSON.stringify(input.details) : '{}'
  db.query(
    `INSERT INTO audit_logs (actor_user_id, actor_username, event_type, target, ip_address, details_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    input.actorUserId ?? null,
    (input.actorUsername || '').trim(),
    input.eventType.trim(),
    (input.target || '').trim(),
    (input.ipAddress || '').trim(),
    detailsJson,
  )
}

/**
 * Lists the most recent audit log events in reverse chronological order.
 *
 * @param limit - Maximum number of records to return (default 50, max 500)
 * @param db - Optional SQLite database instance
 * @returns Array of AuditLogRecord entries
 */
export function listRecentAuditLogs(
  limit: number = 50,
  db: Database = getDatabase(),
): AuditLogRecord[] {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)))
  return db
    .query<AuditLogRecord, [number]>(
      `SELECT id, actor_user_id, actor_username, event_type, target, ip_address, details_json, created_at
       FROM audit_logs
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(safeLimit)
}
