import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  applyImageGalleryFormUpdate,
  humanizeImageFilename,
  normalizeFocalPoint,
  parseImageManifest,
  parseImagesMarkdownSection,
  reconcileContentImages,
  sanitizeMarkdownAlt,
  serializeImagesMarkdownSection,
} from '@/content/imageGallery'
import { listContentImages } from '@/content/imageService'
import { validateAllRecipes } from '@/modules/recipes/analytics'
import { parseRecipeMarkdown } from '@/modules/recipes/parser'
import { invalidateRecipeCache } from '@/modules/recipes/storage'
import { serializeRecipeFromForm } from '@/modules/recipes/writer'

// Valid 1x1 transparent PNG (67 bytes) for Bun.Image processing tests
const TINY_PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
)

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-gallery-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
  invalidateRecipeCache()
})

describe('Shared Image Gallery Primitive', () => {
  it('humanizes filenames and sanitizes Markdown alt text', () => {
    expect(humanizeImageFilename('creme-brulee_01.jpg')).toBe('Creme Brulee 01')
    expect(humanizeImageFilename('berries.webp')).toBe('Berries')
    expect(sanitizeMarkdownAlt('Golden [crust]\nwith sugar')).toBe('Golden (crust) with sugar')
  })

  it('parses and serializes ## Images Markdown (including focal points) losslessly', () => {
    expect(normalizeFocalPoint('focal:52% 28%')).toBe('52% 28%')
    expect(normalizeFocalPoint('120 -5')).toBe('100% 0%')
    expect(normalizeFocalPoint('invalid')).toBeUndefined()

    const md = `1. ![Golden caramelized crust](creme-brulee.jpg "focal:52% 28%")
2. ![Plated with berries](berries.png)`

    const parsed = parseImagesMarkdownSection(md)
    expect(parsed).toEqual([
      { filename: 'creme-brulee.jpg', title: 'Golden caramelized crust', focalPoint: '52% 28%' },
      { filename: 'berries.png', title: 'Plated with berries' },
    ])

    const serialized = serializeImagesMarkdownSection(parsed)
    expect(serialized).toBe(md)
    // Default 50% 50% is omitted for clean Markdown
    expect(
      serializeImagesMarkdownSection([
        { filename: 'center.jpg', title: 'Center', focalPoint: '50% 50%' },
      ]),
    ).toBe('1. ![Center](center.jpg)')
    expect(serializeImagesMarkdownSection([])).toBe('')
  })

  it('reconciles Markdown ## Images against disk files (order, missing, unlisted)', () => {
    const parsed = [
      { filename: 'second.jpg', title: 'Plated Dish' },
      { filename: 'missing.jpg', title: 'Gone Photo' },
      { filename: 'first.jpg', title: 'Prep Step' },
    ]
    const disk = [
      { filename: 'extra-photo.png', sizeBytes: 1200, mimeType: 'image/png', modifiedAt: '' },
      { filename: 'first.jpg', sizeBytes: 2400, mimeType: 'image/jpeg', modifiedAt: '' },
      { filename: 'second.jpg', sizeBytes: 3600, mimeType: 'image/jpeg', modifiedAt: '' },
    ]

    const result = reconcileContentImages(parsed, disk, (f) => `/img/${f}`)
    expect(result.images.map((i) => ({ f: i.filename, t: i.title, u: i.url }))).toEqual([
      { f: 'second.jpg', t: 'Plated Dish', u: '/img/second.jpg' },
      { f: 'first.jpg', t: 'Prep Step', u: '/img/first.jpg' },
      { f: 'extra-photo.png', t: 'Extra Photo', u: '/img/extra-photo.png' },
    ])
    expect(result.missingFromDisk).toEqual([{ filename: 'missing.jpg', title: 'Gone Photo' }])
    expect(result.unlistedOnDisk.map((d) => d.filename)).toEqual(['extra-photo.png'])
  })

  it('parses valid client manifest JSON and ignores malformed entries', () => {
    const raw = JSON.stringify([
      { kind: 'existing', filename: 'a.jpg', title: 'Cover', deleted: false },
      { kind: 'new', uploadIndex: 0, title: 'Fresh Upload' },
      { kind: 'existing', filename: 'b.jpg', title: 'Remove Me', deleted: true },
      { kind: 'invalid' },
    ])
    expect(parseImageManifest(raw)).toEqual([
      { kind: 'existing', filename: 'a.jpg', title: 'Cover', deleted: false },
      { kind: 'new', uploadIndex: 0, title: 'Fresh Upload' },
      { kind: 'existing', filename: 'b.jpg', title: 'Remove Me', deleted: true },
    ])
    // Elysia auto-parses JSON strings in multipart/form-data into native arrays
    expect(parseImageManifest(JSON.parse(raw))).toEqual([
      { kind: 'existing', filename: 'a.jpg', title: 'Cover', deleted: false },
      { kind: 'new', uploadIndex: 0, title: 'Fresh Upload' },
      { kind: 'existing', filename: 'b.jpg', title: 'Remove Me', deleted: true },
    ])
    expect(parseImageManifest('not json')).toBeNull()
  })

  it('round-trips ## Images cleanly through RecipeMD parser and writer', () => {
    const md = serializeRecipeFromForm({
      title: 'Test Tart',
      status: 'Published',
      description: 'Crisp tart.',
      tags: 'dessert',
      servings: '6 slices',
      ingredients: '- *2 cups* flour',
      instructions: 'Bake until golden.',
      images: [
        { filename: 'tart-cover.jpg', title: 'Freshly baked tart' },
        { filename: 'tart-slice.jpg', title: 'Single slice' },
      ],
    })

    expect(md).toContain('## Images\n\n1. ![Freshly baked tart](tart-cover.jpg)\n2. ![Single slice](tart-slice.jpg)')

    const parsed = parseRecipeMarkdown(md)
    expect(parsed.images).toEqual([
      { filename: 'tart-cover.jpg', title: 'Freshly baked tart' },
      { filename: 'tart-slice.jpg', title: 'Single slice' },
    ])
    expect(parsed.instructions).toBe('Bake until golden.')
  })

  it('applies atomic uploads, reorders, title edits, and deletions via applyImageGalleryFormUpdate', async () => {
    const baseDir = makeTempDir()
    const fileA = new File([TINY_PNG], 'prep-step.png', { type: 'image/png' })
    const fileB = new File([TINY_PNG], 'plated-dish.png', { type: 'image/png' })

    // 1. Initial upload with custom titles & order (fileB first as cover)
    const created = await applyImageGalleryFormUpdate({
      baseDir,
      category: 'dessert',
      slug: 'apple-pie',
      existingParsed: [],
      rawManifest: [
        { kind: 'new', uploadIndex: 1, title: 'Warm Apple Pie' },
        { kind: 'new', uploadIndex: 0, title: 'Sliced Apples' },
      ],
      rawFiles: [fileA, fileB],
    })

    expect(created).toEqual([
      { filename: 'plated-dish.png', title: 'Warm Apple Pie' },
      { filename: 'prep-step.png', title: 'Sliced Apples' },
    ])
    expect(listContentImages(baseDir, 'dessert', 'apple-pie').map((i) => i.filename)).toEqual([
      'plated-dish.png',
      'prep-step.png',
    ])

    // 2. Reorder, rename title, and delete plated-dish.png atomically
    const updated = await applyImageGalleryFormUpdate({
      baseDir,
      category: 'dessert',
      slug: 'apple-pie',
      existingParsed: created,
      rawManifest: [
        { kind: 'existing', filename: 'prep-step.png', title: 'Fresh Cinnamon Apples', deleted: false },
        { kind: 'existing', filename: 'plated-dish.png', title: 'Warm Apple Pie', deleted: true },
      ],
      rawFiles: [],
    })

    expect(updated).toEqual([{ filename: 'prep-step.png', title: 'Fresh Cinnamon Apples' }])
    expect(listContentImages(baseDir, 'dessert', 'apple-pie').map((i) => i.filename)).toEqual([
      'prep-step.png',
    ])
  })

  it('flags missing and unlisted image files during validateAllRecipes audit', () => {
    const baseDir = makeTempDir()
    const bundleDir = path.join(baseDir, 'dessert', 'audit-cake')
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(path.join(bundleDir, 'on-disk-unlisted.png'), TINY_PNG)
    fs.writeFileSync(
      path.join(bundleDir, 'audit-cake.md'),
      `---
status: published
tags: dessert
servings: 8 slices
---

# Audit Cake

## Ingredients

- *2 cups* flour

## Instructions

Bake at 350 F.

## Images

1. ![Missing Cover](does-not-exist.png)
`,
    )

    const results = validateAllRecipes(baseDir)
    expect(results).toHaveLength(1)
    expect(results[0].valid).toBe(false)
    expect(results[0].errors.some((e) => e.includes('does-not-exist.png'))).toBe(true)
    expect(results[0].warnings.some((w) => w.includes('on-disk-unlisted.png'))).toBe(true)
  })
})
