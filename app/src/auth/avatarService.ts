/**
 * @file User avatar image processing (160x160 JPEG via native `Bun.Image`) and SQLite BLOB retrieval.
 */

import type { Database } from 'bun:sqlite'
import path from 'node:path'
import { buildAppUrl } from '@/config'
import { getDatabase } from '@/database/sqlite'

const MAX_AVATAR_UPLOAD_BYTES = 5 * 1024 * 1024
const AVATAR_SIZE_PX = 160
const AVATAR_JPEG_QUALITY = 85
const ALLOWED_AVATAR_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const ALLOWED_AVATAR_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

/** Stored SQLite avatar BLOB payload. */
export interface UserAvatarBlob {
  blob: Uint8Array
  mime: string
  version: number
}

/**
 * Builds the authenticated cache-busted avatar URL (`/avatars/:userId?v=<version>`)
 * when a user has an uploaded avatar, or `null` to fall back to initials.
 *
 * @param userId - User ID
 * @param avatarVersion - Non-zero avatar version counter
 * @returns Prefixed avatar URL or null
 */
export function buildUserAvatarUrl(
  userId: number,
  avatarVersion: number | null | undefined,
): string | null {
  if (!userId || userId <= 0 || !avatarVersion || avatarVersion <= 0) {
    return null
  }
  return buildAppUrl(`/avatars/${userId}?v=${avatarVersion}`)
}

/**
 * Validates and converts an uploaded raster image (PNG, JPG, WebP) into a square
 * 160x160 center-cropped JPEG buffer using native `Bun.Image` (stripping EXIF metadata).
 * Rejects `.svg` and `.gif` uploads.
 *
 * @param inputBuffer - Raw uploaded bytes
 * @param filename - Original filename (for extension validation)
 * @param mimeType - Optional browser MIME type
 * @returns Optimized JPEG Uint8Array
 */
export async function processAvatarBuffer(
  inputBuffer: Uint8Array,
  filename: string,
  mimeType?: string,
): Promise<Uint8Array> {
  if (inputBuffer.byteLength === 0) {
    throw new Error('Avatar file is empty.')
  }
  if (inputBuffer.byteLength > MAX_AVATAR_UPLOAD_BYTES) {
    throw new Error('Avatar image must be 5 MB or smaller.')
  }

  const ext = path.extname(filename || '').toLowerCase()
  const mime = (mimeType || '').trim().toLowerCase()
  const extOk = ext ? ALLOWED_AVATAR_EXTS.has(ext) : false
  const mimeOk = mime ? ALLOWED_AVATAR_MIMES.has(mime) : false

  if (!extOk && !mimeOk) {
    throw new Error('Unsupported avatar format. Please upload a PNG, JPEG, or WebP image.')
  }
  if (ext === '.svg' || ext === '.gif' || mime === 'image/svg+xml' || mime === 'image/gif') {
    throw new Error('SVG and GIF images are not allowed for avatars.')
  }

  try {
    const out = await new Bun.Image(inputBuffer)
      .resize(AVATAR_SIZE_PX, AVATAR_SIZE_PX, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: AVATAR_JPEG_QUALITY })
      .bytes()
    return new Uint8Array(out)
  } catch (err) {
    throw new Error(
      `Failed to process avatar image: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

/**
 * Reads a user's stored JPEG avatar BLOB from SQLite.
 *
 * @param userId - Target user ID
 * @param db - Optional SQLite database
 * @returns UserAvatarBlob or null if user has no avatar
 */
export function getUserAvatarBlob(
  userId: number,
  db: Database = getDatabase(),
): UserAvatarBlob | null {
  if (!Number.isInteger(userId) || userId <= 0) {
    return null
  }
  const row = db
    .query<{ avatar_blob: Uint8Array | null; avatar_mime: string; avatar_version: number }, [number]>(
      'SELECT avatar_blob, avatar_mime, avatar_version FROM users WHERE id = ? AND avatar_version > 0 LIMIT 1',
    )
    .get(userId)
  if (!row || !row.avatar_blob || row.avatar_blob.byteLength === 0) {
    return null
  }
  return {
    blob: new Uint8Array(row.avatar_blob),
    mime: row.avatar_mime || 'image/jpeg',
    version: row.avatar_version,
  }
}
