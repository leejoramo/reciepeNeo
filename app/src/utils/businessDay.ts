/**
 * @file Business-day helpers for kitchen operations.
 *
 * A "business day" starts at a configurable Mountain Time hour (default 4am) rather than
 * midnight, so late Closing shifts that run past midnight stay on the correct day.
 * Used by Tasks (checklist rollover) and Inventory (day-of-week par levels).
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'
import { getSystemSetting } from '@/database/systemSettings'
import { MOUNTAIN_TIMEZONE } from './timeZone'

/** Default rollover hour (Mountain Time) when `tasks_day_rollover_hour` is unset or invalid. */
export const DEFAULT_ROLLOVER_HOUR = 4

/**
 * Reads Mountain Time wall-clock parts (year, month, day, hour) for an instant.
 *
 * @param now - Instant to convert
 * @returns Mountain Time calendar parts
 */
function mountainParts(now: Date): { year: number; month: number; day: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MOUNTAIN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0')
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') }
}

/**
 * Formats a UTC-based calendar date as `YYYY-MM-DD`.
 *
 * @param ms - Epoch ms of a UTC midnight representing the calendar date
 * @returns ISO calendar date string
 */
function isoDateFromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/**
 * Computes the kitchen business date (`YYYY-MM-DD`) for an instant. Times before
 * `rolloverHour` (Mountain Time) belong to the previous calendar day.
 *
 * @param now - Instant to evaluate (defaults to current time)
 * @param rolloverHour - Mountain Time hour (0-23) when the business day starts
 * @returns Business date string `YYYY-MM-DD`
 */
export function getBusinessDate(now: Date = new Date(), rolloverHour: number = DEFAULT_ROLLOVER_HOUR): string {
  const p = mountainParts(now)
  let dayMs = Date.UTC(p.year, p.month - 1, p.day)
  if (p.hour < rolloverHour) {
    dayMs -= 86_400_000
  }
  return isoDateFromUtcMs(dayMs)
}

/**
 * Returns the weekday (`0` = Sunday … `6` = Saturday) of a `YYYY-MM-DD` business date.
 *
 * @param businessDate - Business date string
 * @returns Weekday index 0-6
 */
export function getBusinessWeekday(businessDate: string): number {
  const [y, m, d] = businessDate.split('-').map(Number)
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()
}

/**
 * Adds (or subtracts) whole days to a `YYYY-MM-DD` business date.
 *
 * @param businessDate - Business date string
 * @param days - Number of days to add (negative to subtract)
 * @returns Shifted business date string
 */
export function addBusinessDays(businessDate: string, days: number): string {
  const [y, m, d] = businessDate.split('-').map(Number)
  return isoDateFromUtcMs(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) + days * 86_400_000)
}

/**
 * Reads the configured rollover hour from `system_settings.tasks_day_rollover_hour`.
 *
 * @param db - Optional SQLite database
 * @returns Integer hour 0-23 (falls back to `DEFAULT_ROLLOVER_HOUR`)
 */
export function getRolloverHour(db: Database = getDatabase()): number {
  const raw = Number.parseInt(getSystemSetting('tasks_day_rollover_hour', String(DEFAULT_ROLLOVER_HOUR), db), 10)
  return Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : DEFAULT_ROLLOVER_HOUR
}

/**
 * Convenience: today's business date using the configured rollover hour.
 *
 * @param db - Optional SQLite database
 * @param now - Optional instant (defaults to current time)
 * @returns Business date string `YYYY-MM-DD`
 */
export function getCurrentBusinessDate(db: Database = getDatabase(), now: Date = new Date()): string {
  return getBusinessDate(now, getRolloverHour(db))
}

/**
 * Formats a business date for display (e.g. `"Tue, Dec 15"`).
 *
 * @param businessDate - Business date string `YYYY-MM-DD`
 * @returns Short human-friendly label
 */
export function formatBusinessDateLabel(businessDate: string): string {
  const [y, m, d] = businessDate.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)))
}
