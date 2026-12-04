/**
 * @file Path traversal prevention and safe content slug/category utilities.
 */

import path from 'node:path'
import sanitizeFilename from 'sanitize-filename'

/**
 * Converts arbitrary human text (e.g. a recipe title or category name) into a URL-safe slug.
 *
 * @param input - Raw title or category string
 * @returns Lowercase hyphen-separated slug
 */
export function slugify(input: string): string {
  const cleaned = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')

  return cleaned || 'untitled'
}

/**
 * Sanitizes a single path segment (category, recipe slug, or image filename).
 * Rejects empty segments, hidden dotfiles, and traversal sequences.
 *
 * @param segment - Single path segment
 * @returns Sanitized safe segment
 * @throws Error if the segment is empty or unsafe
 */
export function sanitizePathSegment(segment: string): string {
  const trimmed = segment.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.startsWith('.')) {
    throw new Error(`Invalid path segment: "${segment}"`)
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error(`Path separator not allowed in segment: "${segment}"`)
  }
  const safe = sanitizeFilename(trimmed)
  if (!safe || safe === '.' || safe === '..') {
    throw new Error(`Unsafe path segment after sanitization: "${segment}"`)
  }
  return safe
}

/**
 * Safely resolves a relative path inside a base directory, throwing if the resolved path
 * escapes the base directory (path traversal defense).
 *
 * @param baseDir - Absolute root directory boundary
 * @param relativeSegments - One or more relative path segments
 * @returns Verified absolute path strictly within `baseDir`
 * @throws Error if the resolved path escapes `baseDir`
 */
export function resolveSafeContentPath(baseDir: string, ...relativeSegments: string[]): string {
  const resolvedBase = path.resolve(baseDir)
  for (const seg of relativeSegments) {
    if (seg.includes('\0')) {
      throw new Error('Null byte detected in path')
    }
  }
  const candidate = path.resolve(resolvedBase, ...relativeSegments)
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativeSegments.join('/')}"`)
  }
  return candidate
}

/**
 * Validates an uploaded or requested image filename against allowed extensions and path safety.
 *
 * @param filename - Image filename
 * @param allowedExtensions - Set of lowercase extensions without leading dot
 * @returns True if safe and allowed
 */
export function isSafeImageFilename(
  filename: string,
  allowedExtensions: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']),
): boolean {
  try {
    const safe = sanitizePathSegment(filename)
    if (safe !== filename.trim()) {
      return false
    }
    const ext = path.extname(safe).slice(1).toLowerCase()
    return ext.length > 0 && allowedExtensions.has(ext)
  } catch {
    return false
  }
}
