/**
 * @file Shared content-type-agnostic image gallery Markdown parser, serializer,
 * filesystem reconciler, and atomic form-save processor.
 *
 * Canonical Markdown format (`## Images` section):
 * ```markdown
 * ## Images
 *
 * 1. ![Golden caramelized crust](creme-brulee.jpg)
 * 2. ![Plated with berries](berries.jpg)
 * ```
 */

import path from 'node:path'
import {
  type ContentImageInfo,
  deleteContentImage,
  listContentImages,
  processAndSaveImage,
} from './imageService'

/**
 * A single image reference stored in a content file's `## Images` section.
 */
export interface ImageEntry {
  filename: string
  title: string
  /** Optional CSS object-position focal point (e.g. `"52% 28%"`). */
  focalPoint?: string
}

/**
 * An image entry reconciled against actual files on disk, ready for display or editing.
 */
export interface ReconciledImageEntry extends ImageEntry {
  sizeBytes: number
  mimeType: string
  url: string
}

/**
 * Full reconciliation result between Markdown `## Images` and files on disk.
 */
export interface ImageReconcileResult {
  images: ReconciledImageEntry[]
  missingFromDisk: ImageEntry[]
  unlistedOnDisk: ContentImageInfo[]
}

/**
 * JSON manifest item submitted by the `image-gallery` / `image-dropzone` client editor.
 */
export type ImageManifestItem =
  | {
      kind: 'existing'
      filename: string
      title: string
      focalPoint?: string
      deleted?: boolean
    }
  | {
      kind: 'new'
      uploadIndex: number
      title: string
      focalPoint?: string
    }

/**
 * Converts a stored image filename into a clean human-readable default title/alt text.
 * Example: `"creme-brulee_01.jpg"` -> `"Creme Brulee 01"`.
 *
 * @param filename - Image filename
 * @returns Human-readable title string
 */
export function humanizeImageFilename(filename: string): string {
  const base = path.basename(filename, path.extname(filename))
  const cleaned = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) {
    return 'Photo'
  }
  return cleaned
    .split(' ')
    .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : ''))
    .join(' ')
}

/**
 * Sanitizes alt/title text so it safely embeds inside Markdown `![title](filename)`.
 *
 * @param text - Raw user-entered image title
 * @returns Single-line escaped alt text
 */
export function sanitizeMarkdownAlt(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\[/g, '(').replace(/\]/g, ')').trim()
}

/**
 * Validates and normalizes a focal point string (e.g. `"52% 28%"` or `"focal:52% 28%"`).
 * Clamps coordinates to `0..100` integer percentages.
 *
 * @param raw - Raw focal point string
 * @returns Normalized `"X% Y%"` string or undefined if invalid
 */
export function normalizeFocalPoint(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) {
    return undefined
  }
  const cleaned = raw.trim().replace(/^focal:/i, '').trim()
  const match = cleaned.match(/^(-?\d+(?:\.\d+)?)%?\s+(-?\d+(?:\.\d+)?)%?$/)
  if (!match) {
    return undefined
  }
  const x = Math.round(Math.max(0, Math.min(100, Number(match[1]))))
  const y = Math.round(Math.max(0, Math.min(100, Number(match[2]))))
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined
  }
  return `${x}% ${y}%`
}

/**
 * Parses the body of a `## Images` Markdown section into an ordered list of `ImageEntry` items.
 * Supports ordered (`1. ![Title](file.jpg)`) and unordered (`- ![Title](file.jpg)`) lists,
 * plus optional `"focal:X% Y%"` title attributes.
 *
 * @param markdown - Raw body of the `## Images` section
 * @returns Ordered, deduplicated array of ImageEntry items
 */
export function parseImagesMarkdownSection(markdown: string): ImageEntry[] {
  if (!markdown || !markdown.trim()) {
    return []
  }

  const entries: ImageEntry[] = []
  const seen = new Set<string>()
  const lines = markdown.split(/\r?\n/)

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      continue
    }
    // Match optional list marker (`1.` / `-` / `*`), then `![alt](target "optional title")`
    const match = trimmed.match(/^(?:(?:\d+[.)]|[-*+])\s+)?!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/)
    if (!match) {
      continue
    }
    const rawAlt = match[1].trim()
    const rawTarget = match[2].trim().replace(/^\.\//, '')
    const rawTitleAttr = match[3]?.trim()
    let decodedFilename = rawTarget
    try {
      decodedFilename = decodeURIComponent(rawTarget)
    } catch {
      decodedFilename = rawTarget
    }
    const filename = path.basename(decodedFilename)
    if (!filename || seen.has(filename)) {
      continue
    }
    seen.add(filename)
    const focalPoint = normalizeFocalPoint(rawTitleAttr)
    entries.push({
      filename,
      title: rawAlt || humanizeImageFilename(filename),
      ...(focalPoint ? { focalPoint } : {}),
    })
  }

  return entries
}

/**
 * Serializes an ordered list of `ImageEntry` items into canonical `## Images` list Markdown.
 * Returns an empty string when `images` is empty (so the section can be omitted cleanly).
 *
 * @param images - Ordered array of image entries
 * @returns Numbered Markdown image list (without the `## Images` heading)
 */
export function serializeImagesMarkdownSection(images: ImageEntry[]): string {
  if (!images || images.length === 0) {
    return ''
  }

  return images
    .map((img, idx) => {
      const safeTitle = sanitizeMarkdownAlt(img.title) || humanizeImageFilename(img.filename)
      const encodedTarget = encodeURIComponent(img.filename).replace(/%20/g, '%20')
      const focal = normalizeFocalPoint(img.focalPoint)
      const focalSuffix = focal && focal !== '50% 50%' ? ` "focal:${focal}"` : ''
      return `${idx + 1}. ![${safeTitle}](${encodedTarget}${focalSuffix})`
    })
    .join('\n')
}

/**
 * Reconciles parsed `## Images` entries against actual image files on disk:
 * - Keeps the exact order and titles from `parsedEntries` for files present on disk
 * - Records referenced entries missing from disk in `missingFromDisk`
 * - Appends any unlisted disk files alphabetically with humanized titles and records them in `unlistedOnDisk`
 *
 * @param parsedEntries - Entries parsed from `## Images`
 * @param diskImages - Actual image files discovered on disk
 * @param buildUrl - Function building the public URL for a filename
 * @returns Reconciled image list plus audit diagnostics
 */
export function reconcileContentImages(
  parsedEntries: ImageEntry[],
  diskImages: ContentImageInfo[],
  buildUrl: (filename: string) => string,
): ImageReconcileResult {
  const diskByName = new Map<string, ContentImageInfo>()
  for (const img of diskImages) {
    diskByName.set(img.filename, img)
  }

  const images: ReconciledImageEntry[] = []
  const missingFromDisk: ImageEntry[] = []
  const matchedNames = new Set<string>()

  for (const entry of parsedEntries) {
    const disk = diskByName.get(entry.filename)
    if (!disk) {
      missingFromDisk.push(entry)
      continue
    }
    matchedNames.add(entry.filename)
    images.push({
      filename: disk.filename,
      title: entry.title || humanizeImageFilename(disk.filename),
      ...(entry.focalPoint ? { focalPoint: entry.focalPoint } : {}),
      sizeBytes: disk.sizeBytes,
      mimeType: disk.mimeType,
      url: buildUrl(disk.filename),
    })
  }

  const unlistedOnDisk: ContentImageInfo[] = []
  for (const disk of diskImages) {
    if (matchedNames.has(disk.filename)) {
      continue
    }
    unlistedOnDisk.push(disk)
    images.push({
      filename: disk.filename,
      title: humanizeImageFilename(disk.filename),
      sizeBytes: disk.sizeBytes,
      mimeType: disk.mimeType,
      url: buildUrl(disk.filename),
    })
  }

  return { images, missingFromDisk, unlistedOnDisk }
}

/**
 * Safely parses the JSON manifest hidden field submitted by the client image gallery editor.
 * Accepts either a JSON string or an already-parsed array (Elysia auto-parses JSON fields
 * in `multipart/form-data` into native arrays).
 *
 * @param raw - Raw form field value (JSON string or pre-parsed array)
 * @returns Validated array of ImageManifestItem or null if absent/invalid
 */
export function parseImageManifest(raw: unknown): ImageManifestItem[] | null {
  let parsed: unknown
  if (Array.isArray(raw)) {
    parsed = raw
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
  } else {
    return null
  }

  if (!Array.isArray(parsed)) {
    return null
  }
  const items: ImageManifestItem[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const obj = item as Record<string, unknown>
    const title = typeof obj.title === 'string' ? obj.title : ''
    const focalPoint = normalizeFocalPoint(obj.focalPoint)
    if (obj.kind === 'existing' && typeof obj.filename === 'string' && obj.filename.trim()) {
      items.push({
        kind: 'existing',
        filename: path.basename(obj.filename.trim()),
        title,
        ...(focalPoint ? { focalPoint } : {}),
        deleted: obj.deleted === true,
      })
    } else if (
      obj.kind === 'new' &&
      typeof obj.uploadIndex === 'number' &&
      Number.isInteger(obj.uploadIndex) &&
      obj.uploadIndex >= 0
    ) {
      items.push({
        kind: 'new',
        uploadIndex: obj.uploadIndex,
        title,
        ...(focalPoint ? { focalPoint } : {}),
      })
    }
  }
  return items
}

/**
 * Applies an atomic image gallery update for a content item on form submit:
 * 1. Deletes any existing images marked `deleted: true` in the manifest
 * 2. Processes and saves newly uploaded files via `Bun.Image`
 * 3. Returns the final ordered `ImageEntry[]` ready to serialize into `## Images`
 *
 * @param options - Bundle location, existing parsed entries, raw manifest JSON, and uploaded files
 * @returns Final ordered `ImageEntry[]` synchronized with disk
 */
export async function applyImageGalleryFormUpdate(options: {
  baseDir: string
  category: string
  slug: string
  existingParsed: ImageEntry[]
  rawManifest: unknown
  rawFiles: unknown
}): Promise<ImageEntry[]> {
  const { baseDir, category, slug, existingParsed, rawManifest, rawFiles } = options
  const fileList = (Array.isArray(rawFiles) ? rawFiles : rawFiles ? [rawFiles] : []).filter(
    (item): item is File => item instanceof File && item.size > 0 && Boolean(item.name),
  )

  const manifest = parseImageManifest(rawManifest)

  // Save all uploaded files first so we know their canonical sanitized filenames on disk
  const savedFilenames: string[] = []
  for (const file of fileList) {
    const buf = new Uint8Array(await file.arrayBuffer())
    const savedName = await processAndSaveImage(baseDir, category, slug, file.name, buf)
    savedFilenames.push(savedName)
  }

  if (!manifest) {
    // Non-JS fallback: keep reconciled existing order + append any newly uploaded files
    const diskImages = listContentImages(baseDir, category, slug)
    const { images } = reconcileContentImages(existingParsed, diskImages, (f) => f)
    return images.map((img) => ({
      filename: img.filename,
      title: img.title,
      ...(img.focalPoint ? { focalPoint: img.focalPoint } : {}),
    }))
  }

  // Delete any existing images marked for removal
  const deletedSet = new Set<string>()
  for (const item of manifest) {
    if (item.kind === 'existing' && item.deleted) {
      deleteContentImage(baseDir, category, slug, item.filename)
      deletedSet.add(item.filename)
    }
  }

  // Refresh disk inventory after uploads & deletions
  const diskImages = listContentImages(baseDir, category, slug)
  const diskSet = new Set(diskImages.map((d) => d.filename))

  const finalEntries: ImageEntry[] = []
  const seen = new Set<string>()

  for (const item of manifest) {
    if (item.kind === 'existing') {
      if (item.deleted || !diskSet.has(item.filename) || seen.has(item.filename)) {
        continue
      }
      seen.add(item.filename)
      finalEntries.push({
        filename: item.filename,
        title: sanitizeMarkdownAlt(item.title) || humanizeImageFilename(item.filename),
        ...(item.focalPoint ? { focalPoint: item.focalPoint } : {}),
      })
    } else if (item.kind === 'new') {
      const savedName = savedFilenames[item.uploadIndex]
      if (!savedName || !diskSet.has(savedName) || seen.has(savedName)) {
        continue
      }
      seen.add(savedName)
      finalEntries.push({
        filename: savedName,
        title: sanitizeMarkdownAlt(item.title) || humanizeImageFilename(savedName),
        ...(item.focalPoint ? { focalPoint: item.focalPoint } : {}),
      })
    }
  }

  // Safety net: append any remaining disk files not explicitly deleted or listed
  for (const disk of diskImages) {
    if (!seen.has(disk.filename) && !deletedSet.has(disk.filename)) {
      seen.add(disk.filename)
      finalEntries.push({
        filename: disk.filename,
        title: humanizeImageFilename(disk.filename),
      })
    }
  }

  return finalEntries
}
