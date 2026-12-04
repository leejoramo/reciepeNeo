import { describe, expect, it } from 'bun:test'
import {
  humanizeImageFilename,
  parseImageManifest,
  parseImagesMarkdownSection,
  reconcileContentImages,
  sanitizeMarkdownAlt,
  serializeImagesMarkdownSection,
} from '@/content/imageGallery'
import { parseRecipeMarkdown } from '@/modules/recipes/parser'
import { serializeRecipeFromForm } from '@/modules/recipes/writer'

describe('Shared Image Gallery Primitive', () => {
  it('humanizes filenames and sanitizes Markdown alt text', () => {
    expect(humanizeImageFilename('creme-brulee_01.jpg')).toBe('Creme Brulee 01')
    expect(humanizeImageFilename('berries.webp')).toBe('Berries')
    expect(sanitizeMarkdownAlt('Golden [crust]\nwith sugar')).toBe('Golden (crust) with sugar')
  })

  it('parses and serializes ## Images Markdown losslessly', () => {
    const md = `1. ![Golden caramelized crust](creme-brulee.jpg)
2. ![Plated with berries](berries.png)`

    const parsed = parseImagesMarkdownSection(md)
    expect(parsed).toEqual([
      { filename: 'creme-brulee.jpg', title: 'Golden caramelized crust' },
      { filename: 'berries.png', title: 'Plated with berries' },
    ])

    const serialized = serializeImagesMarkdownSection(parsed)
    expect(serialized).toBe(md)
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
})
