import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeDatabase } from '@/database/sqlite'
import { invalidateRecipeCache } from '@/modules/recipes/storage'
import { createApp } from '@/server'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-int-'))
const prevEnv = { ...process.env }

let app: ReturnType<typeof createApp>

beforeAll(() => {
  fs.mkdirSync(path.join(tmpDir, 'dessert', 'creme-brulee'), { recursive: true })
  fs.writeFileSync(
    path.join(tmpDir, 'dessert', 'creme-brulee', 'creme-brulee.md'),
    `---
tags: dessert, vegetarian
scale: 8.0, 2.0, 1.0
servings: 6 portions
---

# Creme Brulee

## Description

Vanilla custard.

## Ingredients

- *600g* heavy cream
- *4* egg yolks

## Instructions

1. Bake at 150°C.
`,
    'utf-8',
  )

  process.env.APP_ENV = 'testing'
  process.env.RECIPES_DIR = tmpDir
  process.env.SQLITE_DB_PATH = ':memory:'
  process.env.GIT_ENABLED = 'false'
  process.env.API_KEYS = 'test-api-key'
  process.env.APP_PREFIX = '/recipeNeo'
  invalidateRecipeCache()
  app = createApp()
})

afterAll(() => {
  closeDatabase()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  for (const key of ['APP_ENV', 'RECIPES_DIR', 'SQLITE_DB_PATH', 'GIT_ENABLED', 'API_KEYS', 'APP_PREFIX']) {
    if (prevEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = prevEnv[key]
    }
  }
})

describe('Integration: REST API & Web Routes (with APP_PREFIX=/recipeNeo)', () => {
  it('serves /heartbeat and redirects / to /recipeNeo/', async () => {
    const hb = await app.handle(new Request('http://localhost/heartbeat'))
    expect(hb.status).toBe(200)

    const root = await app.handle(new Request('http://localhost/'))
    expect(root.status).toBe(302)
    expect(root.headers.get('location')).toBe('/recipeNeo/')

    // Default scale redirect when no ?scale= is provided, and explicit ?scale=1 stays at 1x
    const defaultRedirect = await app.handle(
      new Request('http://localhost/recipeNeo/recipes/dessert/creme-brulee'),
    )
    expect(defaultRedirect.status).toBe(302)
    expect(defaultRedirect.headers.get('location')).toBe('/recipeNeo/recipes/dessert/creme-brulee?scale=8')

    const explicitOne = await app.handle(
      new Request('http://localhost/recipeNeo/recipes/dessert/creme-brulee?scale=1'),
    )
    expect(explicitOne.status).toBe(200)
    const explicitOneHtml = await explicitOne.text()
    expect(explicitOneHtml).toContain('600g')
    expect(explicitOneHtml).toContain('href="/recipeNeo/recipes/dessert/creme-brulee?scale=1"')
  })

  it('renders Home, Recipes, Recipe View with scaling, Stats, Audit, and API Docs with CSP headers', async () => {
    for (const route of [
      '/recipeNeo/',
      '/recipeNeo/recipes',
      '/recipeNeo/recipes/dessert/creme-brulee?scale=2',
      '/recipeNeo/stats',
      '/recipeNeo/validate-all',
      '/recipeNeo/api/docs',
    ]) {
      const res = await app.handle(new Request(`http://localhost${route}`))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-security-policy')).toContain("script-src 'self' 'nonce-")
      const html = await res.text()
      expect(html).toContain('meta name="app-base-path" content="/recipeNeo"')
      if (route.includes('scale=2')) {
        expect(html).toContain('1200g')
      }
    }
  })

  it('enforces CSRF on POST without token, and allows API key CRUD lifecycle', async () => {
    const blocked = await app.handle(
      new Request('http://localhost/recipeNeo/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Blocked', category: 'dessert', ingredients: '- a', instructions: '1. b' }),
      }),
    )
    expect(blocked.status).toBe(403)

    // Create via API key
    const created = await app.handle(
      new Request('http://localhost/recipeNeo/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'test-api-key' },
        body: JSON.stringify({
          title: 'Fruit Salad',
          category: 'salad',
          tags: ['fresh', 'vegan'],
          servings: '4 servings',
          ingredients: '- *2 cups* berries',
          instructions: '1. Toss berries.',
        }),
      }),
    )
    expect(created.status).toBe(201)

    // Fetch scaled JSON
    const fetched = await app.handle(
      new Request('http://localhost/recipeNeo/api/recipes/salad/fruit-salad?scale=2'),
    )
    expect(fetched.status).toBe(200)
    const json = (await fetched.json()) as { rendered: { ingredientsHtml: string } }
    expect(json.rendered.ingredientsHtml).toContain('4 cups')

    // Search index includes new recipe
    const searchRes = await app.handle(new Request('http://localhost/recipeNeo/api/search/index'))
    expect(searchRes.status).toBe(200)
    const searchJson = (await searchRes.json()) as { items: Array<{ id: string }> }
    expect(searchJson.items.some((i) => i.id === 'salad/fruit-salad')).toBe(true)

    // Delete via API key
    const deleted = await app.handle(
      new Request('http://localhost/recipeNeo/api/recipes/salad/fruit-salad', {
        method: 'DELETE',
        headers: { 'x-api-key': 'test-api-key' },
      }),
    )
    expect(deleted.status).toBe(200)
  })

  it('streams a valid ZIP archive on /recipeNeo/export-all', async () => {
    const res = await app.handle(new Request('http://localhost/recipeNeo/export-all'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/zip')
    const bytes = new Uint8Array(await res.arrayBuffer())
    // ZIP magic bytes: PK\x03\x04
    expect(bytes[0]).toBe(0x50)
    expect(bytes[1]).toBe(0x4b)
  })
})
