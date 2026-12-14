/**
 * @file Co-located non-image File Attachments service for page-bundles (`.pdf`, `.txt`, `.csv`,
 * `.xlsx`, `.docx`) with strict extension allowlist, size limit, safe filename sanitization,
 * and atomic Git auto-versioning inside `withRepoLock()`.
 */

import fs from 'node:fs'
import path from 'node:path'
import sanitizeFilename from 'sanitize-filename'
import { getConfig } from '@/config'
import { type GitAuthorInfo, gitCommitPaths, withRepoLock } from '@/content/gitOperations'
import { resolveSafeContentPath } from '@/utils/pathSafety'

/** Allowed non-image attachment extensions mapped to safe MIME types. */
export const ALLOWED_ATTACHMENT_MIMES: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

/** Metadata describing a co-located attachment inside a page-bundle. */
export interface BundleAttachmentInfo {
  filename: string
  ext: string
  mimeType: string
  sizeBytes: number
  formattedSize: string
}

/**
 * Formats a byte size into a compact human-readable string (e.g. `142 KB`, `2.4 MB`).
 *
 * @param bytes - File size in bytes
 * @returns Formatted size string
 */
export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Resolves the safe MIME type for an allowed attachment filename, or `null` if disallowed.
 *
 * @param filename - Candidate filename
 * @returns MIME type string or null
 */
export function getAttachmentMimeType(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase()
  return ALLOWED_ATTACHMENT_MIMES[ext] ?? null
}

/**
 * Lists all allowed non-image attachments co-located inside `bundleDir`.
 *
 * @param bundleDir - Absolute path to the page-bundle directory
 * @returns Sorted array of BundleAttachmentInfo
 */
export function listBundleAttachments(bundleDir: string): BundleAttachmentInfo[] {
  if (!fs.existsSync(bundleDir)) {
    return []
  }
  const results: BundleAttachmentInfo[] = []
  for (const entry of fs.readdirSync(bundleDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.') || entry.name.startsWith('_')) {
      continue
    }
    const mimeType = getAttachmentMimeType(entry.name)
    if (!mimeType) {
      continue
    }
    const fullPath = resolveSafeContentPath(bundleDir, entry.name)
    const sizeBytes = fs.statSync(fullPath).size
    results.push({
      filename: entry.name,
      ext: path.extname(entry.name).toLowerCase(),
      mimeType,
      sizeBytes,
      formattedSize: formatAttachmentSize(sizeBytes),
    })
  }
  return results.sort((a, b) => a.filename.localeCompare(b.filename))
}

/**
 * Validates and saves an uploaded attachment file inside `bundleDir` atomically and commits to Git.
 *
 * @param bundleDir - Absolute path to the target page-bundle directory
 * @param originalName - Uploaded filename
 * @param bytes - File contents as Uint8Array
 * @param commitMessage - Git commit message
 * @param author - Optional Git author override
 * @param contentDir - Optional content repo root
 * @returns Saved sanitized filename
 */
export async function saveBundleAttachment(
  bundleDir: string,
  originalName: string,
  bytes: Uint8Array,
  commitMessage: string,
  author?: GitAuthorInfo,
  contentDir?: string,
): Promise<string> {
  const config = getConfig()
  if (bytes.byteLength === 0) {
    throw new Error('Uploaded file is empty.')
  }
  if (bytes.byteLength > config.maxUploadBytes) {
    throw new Error(`File exceeds maximum allowed size (${formatAttachmentSize(config.maxUploadBytes)}).`)
  }

  const safeName = sanitizeFilename(path.basename(originalName)).replace(/\s+/g, '-')
  const mime = getAttachmentMimeType(safeName)
  if (!safeName || !mime) {
    throw new Error(
      `Unsupported attachment type. Allowed extensions: ${Object.keys(ALLOWED_ATTACHMENT_MIMES).join(', ')}`,
    )
  }

  const repoRoot = path.resolve(contentDir ?? config.contentDir)
  const destPath = resolveSafeContentPath(bundleDir, safeName)

  await withRepoLock(repoRoot, async () => {
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(destPath, bytes)
    const relPath = path.relative(repoRoot, destPath)
    await gitCommitPaths([relPath], commitMessage, {
      repoDir: repoRoot,
      authorName: author?.authorName,
      authorEmail: author?.authorEmail,
    })
  })

  return safeName
}

/**
 * Deletes an attachment from `bundleDir` atomically and commits the removal to Git.
 *
 * @param bundleDir - Absolute path to the page-bundle directory
 * @param filename - Attachment filename to remove
 * @param author - Optional Git author override
 * @param contentDir - Optional content repo root
 * @returns True if deleted, false if not found
 */
export async function deleteBundleAttachment(
  bundleDir: string,
  filename: string,
  author?: GitAuthorInfo,
  contentDir?: string,
): Promise<boolean> {
  if (!getAttachmentMimeType(filename)) {
    return false
  }
  const destPath = resolveSafeContentPath(bundleDir, filename)
  if (!fs.existsSync(destPath)) {
    return false
  }
  const repoRoot = path.resolve(contentDir ?? getConfig().contentDir)
  await withRepoLock(repoRoot, async () => {
    fs.unlinkSync(destPath)
    const relPath = path.relative(repoRoot, destPath)
    await gitCommitPaths([relPath], `Remove attachment ${filename}`, {
      repoDir: repoRoot,
      authorName: author?.authorName,
      authorEmail: author?.authorEmail,
    })
  })
  return true
}

const ALLOWED_BUNDLE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'])

/**
 * Initial item payload consumed by the unified `imageGallery` editor widget
 * for both co-located photos and document attachments inside a page-bundle.
 */
export interface BundleMediaEditorItem {
  filename: string
  title: string
  sizeBytes: number
  url: string
}

/**
 * Builds the initial list of co-located photos and document attachments in `bundleDir`
 * for rendering inside the unified `imageGallery` edit widget.
 *
 * @param bundleDir - Absolute path to the page-bundle directory
 * @param imageFilenames - Known image filenames co-located in the bundle
 * @param buildFileUrl - Callback returning the browser URL for a filename
 * @returns Combined array of `BundleMediaEditorItem` entries
 */
export function buildBundleMediaEditorItems(
  bundleDir: string,
  imageFilenames: string[],
  buildFileUrl: (filename: string) => string,
): BundleMediaEditorItem[] {
  const items: BundleMediaEditorItem[] = []
  for (const filename of imageFilenames) {
    let sizeBytes = 0
    try {
      const fullPath = resolveSafeContentPath(bundleDir, filename)
      if (fs.existsSync(fullPath)) {
        sizeBytes = fs.statSync(fullPath).size
      }
    } catch {
      sizeBytes = 0
    }
    items.push({
      filename,
      title: filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
      sizeBytes,
      url: buildFileUrl(filename),
    })
  }
  for (const att of listBundleAttachments(bundleDir)) {
    items.push({
      filename: att.filename,
      title: att.filename,
      sizeBytes: att.sizeBytes,
      url: buildFileUrl(att.filename),
    })
  }
  return items
}

function isAllowedBundleMediaFile(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase()
  return Boolean(ALLOWED_ATTACHMENT_MIMES[ext]) || ALLOWED_BUNDLE_IMAGE_EXTS.has(ext)
}

function extractUploadedFiles(raw: unknown): File[] {
  if (raw instanceof File && raw.size > 0) {
    return [raw]
  }
  if (Array.isArray(raw)) {
    return raw.filter((v): v is File => v instanceof File && v.size > 0)
  }
  return []
}

/**
 * Applies staged additions and deletions from the unified `imageGallery` editor widget
 * (`<fieldName>` file inputs + `<fieldName>_manifest` JSON) to a page-bundle directory
 * and commits all changes atomically to Git.
 *
 * @param bundleDir - Absolute path to the page-bundle directory
 * @param body - Parsed multipart form body
 * @param fieldName - Schema field name (defaults to `'attachments'`)
 * @param author - Optional Git author override
 * @param contentDir - Optional content repo root
 * @returns Summary of `{ added, removed }` filenames
 */
export async function applyBundleMediaFormUpdate(
  bundleDir: string,
  body: Record<string, unknown>,
  fieldName = 'attachments',
  author?: GitAuthorInfo,
  contentDir?: string,
): Promise<{ added: string[]; removed: string[] }> {
  const config = getConfig()
  const manifestRaw = typeof body[`${fieldName}_manifest`] === 'string'
    ? String(body[`${fieldName}_manifest`]).trim()
    : ''
  const uploadedFiles = extractUploadedFiles(body[fieldName])

  const toDelete = new Set<string>()
  if (manifestRaw) {
    try {
      const parsed = JSON.parse(manifestRaw)
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (
            entry &&
            typeof entry === 'object' &&
            (entry as { kind?: string }).kind === 'existing' &&
            (entry as { deleted?: boolean }).deleted === true &&
            typeof (entry as { filename?: string }).filename === 'string'
          ) {
            const fname = path.basename((entry as { filename: string }).filename)
            if (isAllowedBundleMediaFile(fname)) {
              toDelete.add(fname)
            }
          }
        }
      }
    } catch {
      // Ignore malformed manifest JSON
    }
  }

  if (toDelete.size === 0 && uploadedFiles.length === 0) {
    return { added: [], removed: [] }
  }

  const repoRoot = path.resolve(contentDir ?? config.contentDir)
  const added: string[] = []
  const removed: string[] = []
  const touchedRelPaths: string[] = []

  // Read uploaded file buffers before acquiring the repo lock
  const preparedUploads: Array<{ safeName: string; bytes: Uint8Array }> = []
  for (const file of uploadedFiles) {
    if (file.size === 0 || file.size > config.maxUploadBytes) {
      continue
    }
    const safeName = sanitizeFilename(path.basename(file.name)).replace(/\s+/g, '-')
    if (!safeName || !isAllowedBundleMediaFile(safeName)) {
      continue
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.byteLength > 0 && bytes.byteLength <= config.maxUploadBytes) {
      preparedUploads.push({ safeName, bytes })
    }
  }

  await withRepoLock(repoRoot, async () => {
    fs.mkdirSync(bundleDir, { recursive: true })

    for (const fname of toDelete) {
      const target = resolveSafeContentPath(bundleDir, fname)
      if (fs.existsSync(target)) {
        fs.unlinkSync(target)
        removed.push(fname)
        touchedRelPaths.push(path.relative(repoRoot, target))
      }
    }

    for (const item of preparedUploads) {
      const destPath = resolveSafeContentPath(bundleDir, item.safeName)
      fs.writeFileSync(destPath, item.bytes)
      added.push(item.safeName)
      touchedRelPaths.push(path.relative(repoRoot, destPath))
    }

    if (touchedRelPaths.length > 0) {
      await gitCommitPaths(
        touchedRelPaths,
        `Update media & attachments (+${added.length}/-${removed.length})`,
        {
          repoDir: repoRoot,
          authorName: author?.authorName,
          authorEmail: author?.authorEmail,
        },
      )
    }
  })

  return { added, removed }
}
