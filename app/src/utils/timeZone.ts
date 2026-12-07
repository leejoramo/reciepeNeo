/**
 * @file Centralized Mountain Time (America/Denver) presentation helpers.
 * All user-facing dates and times must be formatted through these utilities.
 */

export const MOUNTAIN_TIMEZONE = 'America/Denver'

/**
 * Converts a Date, timestamp, or ISO string into a valid Date object.
 *
 * @param input - Date value to normalize
 * @returns Valid Date instance or null if invalid
 */
function toValidDate(input: Date | string | number | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') {
    return null
  }
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) {
    return null
  }
  return d
}

/**
 * Formats a date/time value in Mountain Time (e.g., "Dec 4, 2026, 8:50 AM MST").
 *
 * @param input - Date, ISO string, or epoch ms
 * @returns Formatted Mountain Time string or empty string if invalid
 */
export function formatMountainDateTime(input: Date | string | number | null | undefined): string {
  const d = toValidDate(input)
  if (!d) {
    return ''
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: MOUNTAIN_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(d)
}

/**
 * Formats a date value in Mountain Time (e.g., "Dec 4, 2026").
 *
 * @param input - Date, ISO string, or epoch ms
 * @returns Formatted Mountain Date string or empty string if invalid
 */
export function formatMountainDate(input: Date | string | number | null | undefined): string {
  const d = toValidDate(input)
  if (!d) {
    return ''
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: MOUNTAIN_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d)
}

/**
 * Formats a time value in Mountain Time (e.g., "8:50 AM MST").
 *
 * @param input - Date, ISO string, or epoch ms
 * @returns Formatted Mountain Time string or empty string if invalid
 */
export function formatMountainTime(input: Date | string | number | null | undefined): string {
  const d = toValidDate(input)
  if (!d) {
    return ''
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: MOUNTAIN_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(d)
}

/**
 * Formats a date/time as canonical Mountain Time `YYYY-MM-DD HH:MM:SS` (24-hour, zero-padded)
 * for Markdown files such as `comments.md`.
 *
 * @param input - Date, ISO string, or epoch ms (defaults to current time)
 * @returns Mountain Time `YYYY-MM-DD HH:MM:SS` string
 */
export function formatMountainTimestamp(input: Date | string | number = new Date()): string {
  const d = toValidDate(input) ?? new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MOUNTAIN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)

  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

function parseMountainWallClock(ts: string): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  ms: number
} | null {
  const m = ts.trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/)
  if (!m) {
    return null
  }
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    ms: Date.UTC(year, month - 1, day, hour, minute, second),
  }
}

/**
 * Formats a Mountain Time `YYYY-MM-DD HH:MM:SS` timestamp as a human-friendly relative label
 * (`"just now"`, `"14m ago"`, `"3h ago"`, `"Yesterday"`, `"4d ago"`, `"Dec 7"`, `"Dec 7, 2025"`).
 *
 * @param mountainTimestamp - Canonical Mountain Time `YYYY-MM-DD HH:MM:SS` string
 * @param now - Optional reference Date (defaults to current time)
 * @returns Relative timestamp string
 */
export function formatRelativeMountainTime(
  mountainTimestamp: string,
  now: Date = new Date(),
): string {
  const target = parseMountainWallClock(mountainTimestamp)
  const current = parseMountainWallClock(formatMountainTimestamp(now))
  if (!target || !current) {
    return mountainTimestamp
  }

  const diffSec = Math.max(0, Math.floor((current.ms - target.ms) / 1000))
  if (diffSec < 60) {
    return 'just now'
  }
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) {
    return `${diffMin}m ago`
  }
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) {
    return `${diffHr}h ago`
  }

  const targetDayMs = Date.UTC(target.year, target.month - 1, target.day)
  const currentDayMs = Date.UTC(current.year, current.month - 1, current.day)
  const diffDays = Math.round((currentDayMs - targetDayMs) / 86_400_000)

  if (diffDays === 1) {
    return 'Yesterday'
  }
  if (diffDays > 1 && diffDays < 7) {
    return `${diffDays}d ago`
  }

  const monthName = SHORT_MONTHS[target.month - 1] ?? String(target.month)
  if (target.year === current.year) {
    return `${monthName} ${target.day}`
  }
  return `${monthName} ${target.day}, ${target.year}`
}

/**
 * Checks whether a canonical Mountain Time `YYYY-MM-DD HH:MM:SS` timestamp is at least
 * `days` days older than `now`.
 *
 * @param mountainTimestamp - Canonical Mountain Time `YYYY-MM-DD HH:MM:SS` string
 * @param days - Threshold in days (e.g. `7`)
 * @param now - Optional reference Date (defaults to current time)
 * @returns True if `now - mountainTimestamp >= days * 86400s`
 */
export function isMountainTimestampOlderThanDays(
  mountainTimestamp: string | null | undefined,
  days: number,
  now: Date = new Date(),
): boolean {
  if (!mountainTimestamp) {
    return false
  }
  const target = parseMountainWallClock(mountainTimestamp)
  const current = parseMountainWallClock(formatMountainTimestamp(now))
  if (!target || !current) {
    return false
  }
  return current.ms - target.ms >= days * 86_400_000
}
