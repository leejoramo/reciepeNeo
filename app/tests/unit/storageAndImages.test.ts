import { afterAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  deleteContentImage,
  getContentImagePath,
  listContentImages,
  processAndSaveImage,
} from '@/content/imageService'
import {
  deleteRecipe,
  getCategoryMetadata,
  getStoredRecipe,
  invalidateRecipeCache,
  moveAndSaveRecipe,
  saveRecipe,
} from '@/modules/recipes/storage'
import { consumeFlash, redirectWithFlash } from '@/utils/flash'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-storage-unit-'))

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('ImageService (Bun.Image), Named Page-Bundle Storage & Flash', () => {
  it('processes, lists, serves, and deletes images in <category>/<slug>/', async () => {
    const savedName = await processAndSaveImage(tmpRoot, 'dessert', 'pie', 'Apple Pie.png', TINY_PNG)
    expect(savedName).toBe('apple-pie.png')

    const listed = listContentImages(tmpRoot, 'dessert', 'pie')
    expect(listed.length).toBe(1)
    expect(listed[0].filename).toBe('apple-pie.png')
    expect(listed[0].mimeType).toBe('image/png')

    const imgPath = getContentImagePath(tmpRoot, 'dessert', 'pie', 'apple-pie.png')
    expect(imgPath).not.toBeNull()
    expect(fs.existsSync(imgPath!)).toBe(true)

    // Duplicate upload auto-increments filename cleanly
    const secondName = await processAndSaveImage(tmpRoot, 'dessert', 'pie', 'Apple Pie.png', TINY_PNG)
    expect(secondName).toBe('apple-pie-1.png')

    // Rejects unsupported formats
    await expect(
      processAndSaveImage(tmpRoot, 'dessert', 'pie', 'evil.svg', Buffer.from('<svg></svg>')),
    ).rejects.toThrow(/Unsupported image format/)

    expect(deleteContentImage(tmpRoot, 'dessert', 'pie', 'apple-pie.png')).toBe(true)
    expect(listContentImages(tmpRoot, 'dessert', 'pie').map((i) => i.filename)).toEqual(['apple-pie-1.png'])
  })

  it('atomically moves/renames a recipe bundle with co-located images and deletes cleanly', async () => {
    const prevGit = process.env.GIT_ENABLED
    process.env.GIT_ENABLED = 'false'
    try {
      const md = `---\nstatus: published\ntags: pie\n---\n\n# Apple Pie\n\n## Ingredients\n\n- *3* apples\n\n## Instructions\n\n1. Bake.\n`
      await saveRecipe('dessert', 'apple-pie', md, { recipesDir: tmpRoot, isNew: true })
      await processAndSaveImage(tmpRoot, 'dessert', 'apple-pie', 'slice.png', TINY_PNG)

      const moved = await moveAndSaveRecipe('dessert/apple-pie', 'brunch', 'warm-apple-pie', md, tmpRoot)
      expect(moved.id).toBe('brunch/warm-apple-pie')
      expect(getStoredRecipe('dessert/apple-pie', tmpRoot)).toBeNull()
      expect(listContentImages(tmpRoot, 'brunch', 'warm-apple-pie').length).toBe(1)

      const deleted = await deleteRecipe('brunch/warm-apple-pie', tmpRoot)
      expect(deleted).toBe(true)
      expect(getStoredRecipe('brunch/warm-apple-pie', tmpRoot)).toBeNull()
      invalidateRecipeCache()
    } finally {
      process.env.GIT_ENABLED = prevGit
    }
  })

  it('reads _category.md title and description with fallback', () => {
    fs.mkdirSync(path.join(tmpRoot, 'breakfast'), { recursive: true })
    fs.writeFileSync(
      path.join(tmpRoot, 'breakfast', '_category.md'),
      '# Morning Classics\n\nWarm pancakes and eggs.\n',
      'utf-8',
    )

    const meta = getCategoryMetadata('breakfast', tmpRoot)
    expect(meta.title).toBe('Morning Classics')
    expect(meta.description).toBe('Warm pancakes and eggs.')

    const fallback = getCategoryMetadata('side-dish', tmpRoot)
    expect(fallback.title).toBe('Side Dish')
    expect(fallback.description).toBe('')
  })

  it('creates and consumes one-shot flash cookies', () => {
    const resp = redirectWithFlash('/recipes', 'Saved!', 'success')
    expect(resp.status).toBe(302)
    expect(resp.headers.get('location')).toBe('/recipes')
    const setCookie = resp.headers.get('set-cookie') || ''
    expect(setCookie).toContain('rs_flash=')

    const rawPair = setCookie.split(';')[0]
    const req = new Request('http://localhost/recipes', { headers: { Cookie: rawPair } })
    const flash = consumeFlash(req, {})
    expect(flash).toEqual({ type: 'success', text: 'Saved!' })
  })
})
