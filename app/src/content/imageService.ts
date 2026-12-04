/**
 * @file Shared content image processing (Bun.Image), discovery, and management service.
 * Enforces the single canonical Named Page-Bundle layout:
 * `<baseDir>/<category>/<slug>/<image-filename>`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'
import { isSafeImageFilename, resolveSafeContentPath, sanitizePathSegment } from '@/utils/pathSafety'

const log = createLogger(relativePath(import.meta.url))

/**
 * Metadata for a single stored content image.
 */
export interface ContentImageInfo {
  filename: string
  sizeBytes: number
  mimeType: string
  modifiedAt: string
}

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/**
 * Resolves the canonical page-bundle directory (`<baseDir>/<category>/<slug>`).
 * Both `<slug>.md` and co-located image files live directly inside this directory.
 *
 * @param baseDir - Root content directory
 * @param category - Category folder name
 * @param slug - Content item slug (without `.md`)
 * @returns Safe absolute directory path
 */
export function getContentBundleDir(baseDir: string, category: string, slug: string): string {
  const safeCategory = sanitizePathSegment(category)
  const safeSlug = sanitizePathSegment(slug)
  return resolveSafeContentPath(baseDir, safeCategory, safeSlug)
}

/**
 * Lists all valid image files stored in a content item's bundle directory, sorted alphabetically.
 *
 * @param baseDir - Root content directory
 * @param category - Category folder name
 * @param slug - Content item slug
 * @returns Sorted list of ContentImageInfo records
 */
export function listContentImages(baseDir: string, category: string, slug: string): ContentImageInfo[] {
  const config = getConfig()
  const bundleDir = getContentBundleDir(baseDir, category, slug)
  if (!fs.existsSync(bundleDir)) {
    return []
  }

  const entries = fs.readdirSync(bundleDir, { withFileTypes: true })
  const images: ContentImageInfo[] = []

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue
    }
    if (!isSafeImageFilename(entry.name, config.allowedImageExtensions)) {
      continue
    }
    const fullPath = path.join(bundleDir, entry.name)
    const stats = fs.statSync(fullPath)
    const ext = path.extname(entry.name).toLowerCase()
    images.push({
      filename: entry.name,
      sizeBytes: stats.size,
      mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
      modifiedAt: stats.mtime.toISOString(),
    })
  }

  return images.sort((a, b) => a.filename.localeCompare(b.filename))
}

/**
 * Resolves the absolute file path for a specific image inside a content bundle.
 *
 * @param baseDir - Root content directory
 * @param category - Category folder name
 * @param slug - Content item slug
 * @param filename - Requested image filename
 * @returns Absolute path if safe and existing, otherwise null
 */
export function getContentImagePath(
  baseDir: string,
  category: string,
  slug: string,
  filename: string,
): string | null {
  const config = getConfig()
  if (!isSafeImageFilename(filename, config.allowedImageExtensions)) {
    return null
  }
  const bundleDir = getContentBundleDir(baseDir, category, slug)
  const candidate = resolveSafeContentPath(bundleDir, filename)
  return fs.existsSync(candidate) ? candidate : null
}

/**
 * Processes an uploaded image buffer via native `Bun.Image` (resizing within max bounds
 * without enlargement and optimizing quality) and writes it directly into `<category>/<slug>/`.
 *
 * @param baseDir - Root content directory
 * @param category - Category folder name
 * @param slug - Content item slug
 * @param originalFilename - Uploaded file name
 * @param inputBuffer - Raw uploaded bytes
 * @returns Saved filename
 */
export async function processAndSaveImage(
  baseDir: string,
  category: string,
  slug: string,
  originalFilename: string,
  inputBuffer: Uint8Array,
): Promise<string> {
  const config = getConfig()
  if (inputBuffer.byteLength > config.maxUploadBytes) {
    throw new Error(`Image exceeds maximum upload size of ${config.maxUploadBytes} bytes`)
  }

  const ext = path.extname(originalFilename).toLowerCase()
  const rawBase = path.basename(originalFilename, ext)
  const extWithoutDot = ext.slice(1)
  if (!config.allowedImageExtensions.has(extWithoutDot)) {
    throw new Error(`Unsupported image format: "${ext || 'unknown'}"`)
  }

  const safeBase = sanitizePathSegment(rawBase.replace(/\s+/g, '-').toLowerCase() || 'image')
  const bundleDir = getContentBundleDir(baseDir, category, slug)
  fs.mkdirSync(bundleDir, { recursive: true })

  let targetFilename = `${safeBase}${ext === '.jpeg' ? '.jpg' : ext}`
  let counter = 1
  while (fs.existsSync(path.join(bundleDir, targetFilename))) {
    targetFilename = `${safeBase}-${counter}${ext === '.jpeg' ? '.jpg' : ext}`
    counter++
  }

  const targetPath = resolveSafeContentPath(bundleDir, targetFilename)

  if (ext === '.gif') {
    await Bun.write(targetPath, inputBuffer)
    return targetFilename
  }

  try {
    let pipeline = new Bun.Image(inputBuffer).resize(config.maxImageWidth, config.maxImageHeight, {
      withoutEnlargement: true,
      fit: 'inside',
    })

    if (ext === '.png') {
      pipeline = pipeline.png()
    } else if (ext === '.webp') {
      pipeline = pipeline.webp({ quality: config.imageQuality })
    } else {
      pipeline = pipeline.jpeg({ quality: config.imageQuality })
    }

    await pipeline.write(targetPath)
  } catch (err) {
    log.WARN(`Bun.Image processing failed for ${originalFilename}`, err)
    throw new Error(
      `Failed to process image "${originalFilename}": ${err instanceof Error ? err.message : String(err)}`,
    )
  }

  return targetFilename
}

/**
 * Deletes a single image from a content item's bundle directory.
 *
 * @param baseDir - Root content directory
 * @param category - Category folder name
 * @param slug - Content item slug
 * @param filename - Filename to delete
 * @returns True if deleted, false if not found
 */
export function deleteContentImage(
  baseDir: string,
  category: string,
  slug: string,
  filename: string,
): boolean {
  const imagePath = getContentImagePath(baseDir, category, slug, filename)
  if (!imagePath) {
    return false
  }
  fs.unlinkSync(imagePath)
  return true
}
