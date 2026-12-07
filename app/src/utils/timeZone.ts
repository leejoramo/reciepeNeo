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
