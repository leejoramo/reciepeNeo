import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiToken, createSession, createUser, grantRole } from '@/auth/rbacService'
import { closeDatabase } from '@/database/sqlite'
import { SESSION_COOKIE_NAME } from '@/guards/auth'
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
  process.env.AUTH_ENABLED = 'false'
  process.env.RECIPES_DIR = tmpDir
  process.env.SQLITE_DB_PATH = ':memory:'
  process.env.GIT_ENABLED = 'false'
  process.env.APP_PREFIX = '/recipeNeo'
  invalidateRecipeCache()
  app = createApp()
})

afterAll(() => {
  closeDatabase()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  for (const key of [
    'APP_ENV',
    'AUTH_ENABLED',
    'RECIPES_DIR',
    'SQLITE_DB_PATH',
    'GIT_ENABLED',
    'API_KEYS',
    'APP_PREFIX',
  ]) {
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

    // Static assets under APP_PREFIX (including cache-busting query strings) must always return 200
    for (const asset of [
      '/recipeNeo/static/js/tiptap-editor.js?v=123',
      '/recipeNeo/static/js/image-gallery-editor.js?v=123',
      '/recipeNeo/static/css/recipeserver.css?v=123',
      '/recipeNeo/static/vendor/css/blades.min.css',
    ]) {
      const assetRes = await app.handle(new Request(`http://localhost${asset}`))
      expect(assetRes.status).toBe(200)
    }

    // Path traversal attempts on /static/* must never return 200
    const traversalRes = await app.handle(
      new Request('http://localhost/recipeNeo/static/%2e%2e/package.json'),
    )
    expect(traversalRes.status).toBeGreaterThanOrEqual(400)

    // Legacy /images management route redirects cleanly to the inline edit page section
    const legacyImagesRes = await app.handle(
      new Request('http://localhost/recipeNeo/recipes/dessert/creme-brulee/images'),
    )
    expect(legacyImagesRes.status).toBe(302)
    expect(legacyImagesRes.headers.get('location')).toBe(
      '/recipeNeo/recipes/dessert/creme-brulee/edit#recipe-images-section',
    )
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

    // Create via SQLite user-bound API token
    const apiOwner = await createUser({
      username: 'api-owner',
      email: 'api-owner@example.com',
      displayName: 'API Owner',
    })
    grantRole('user', apiOwner.id, 'Super User', '/')
    const { token: userApiToken } = createApiToken(apiOwner.id, 'Integration Test Token')

    const created = await app.handle(
      new Request('http://localhost/recipeNeo/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': userApiToken },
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

    // Delete via user-bound API token
    const deleted = await app.handle(
      new Request('http://localhost/recipeNeo/api/recipes/salad/fruit-salad', {
        method: 'DELETE',
        headers: { 'x-api-key': userApiToken },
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

  it('enforces AUTH_ENABLED=true with /login redirect, 401 API, and Plone-Lite scoped roles', async () => {
    process.env.AUTH_ENABLED = 'true'
    try {
      // 1. Anonymous browser request redirects to /recipeNeo/login?next=...
      const anonPage = await app.handle(new Request('http://localhost/recipeNeo/recipes'))
      expect(anonPage.status).toBe(302)
      expect(anonPage.headers.get('location')).toContain('/recipeNeo/login?next=')

      // 2. Anonymous API request returns 401 JSON
      const anonApi = await app.handle(new Request('http://localhost/recipeNeo/api/recipes'))
      expect(anonApi.status).toBe(401)

      // 3. Reader scoped to /recipes can view /recipes but gets 403 on /recipes/new and /admin/users
      const reader = await createUser({
        username: 'reader1',
        email: 'reader1@example.com',
        password: 'Password123!',
      })
      grantRole('user', reader.id, 'Reader', '/recipes')
      const readerToken = createSession(reader.id)

      const okRead = await app.handle(
        new Request('http://localhost/recipeNeo/recipes', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${readerToken}` },
        }),
      )
      expect(okRead.status).toBe(200)

      const forbiddenWrite = await app.handle(
        new Request('http://localhost/recipeNeo/recipes/new', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${readerToken}` },
        }),
      )
      expect(forbiddenWrite.status).toBe(403)

      const forbiddenAdmin = await app.handle(
        new Request('http://localhost/recipeNeo/admin/users', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${readerToken}` },
        }),
      )
      expect(forbiddenAdmin.status).toBe(403)

      // 4. Super User on / can access /admin/users
      const superUser = await createUser({
        username: 'admin1',
        email: 'admin1@example.com',
        password: 'Password123!',
      })
      grantRole('user', superUser.id, 'Super User', '/')
      const adminToken = createSession(superUser.id)

      const okAdmin = await app.handle(
        new Request('http://localhost/recipeNeo/admin/users', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
        }),
      )
      expect(okAdmin.status).toBe(200)
      expect(await okAdmin.text()).toContain('Users, Groups, Scoped Roles & API Tokens')

      // 5. Editor-only compliance warning banner on recipes with validation issues
      const missingMetaDir = path.join(tmpDir, 'dessert', 'minimal-toast')
      fs.mkdirSync(missingMetaDir, { recursive: true })
      fs.writeFileSync(
        path.join(missingMetaDir, 'minimal-toast.md'),
        ['---', 'status: Published', '---', '', '# Minimal Toast', '', '## Ingredients', '', '- *1 slice* bread', '', '## Instructions', '', '1. Toast it.'].join('\n'),
        'utf-8',
      )

      const editorView = await app.handle(
        new Request('http://localhost/recipeNeo/recipes/dessert/minimal-toast?scale=1', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
        }),
      )
      expect(editorView.status).toBe(200)
      const editorHtml = await editorView.text()
      expect(editorHtml).toContain('compliance-banner')
      expect(editorHtml).toContain('No tags defined in frontmatter')
      expect(editorHtml).toContain('/recipeNeo/recipes/dessert/minimal-toast/edit')
      expect(editorHtml).toContain('<summary>Tools</summary>')
      expect(editorHtml).toContain('/recipeNeo/export-all')

      const readerView = await app.handle(
        new Request('http://localhost/recipeNeo/recipes/dessert/minimal-toast?scale=1', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${readerToken}` },
        }),
      )
      expect(readerView.status).toBe(200)
      const readerHtml = await readerView.text()
      expect(readerHtml).not.toContain('compliance-banner')
      expect(readerHtml).not.toContain('/recipeNeo/recipes/dessert/minimal-toast/edit')
      expect(readerHtml).not.toContain('<summary>Tools</summary>')
      expect(readerHtml).not.toContain('/recipeNeo/inventory')
      expect(readerHtml).not.toContain('/recipeNeo/stats')
      expect(readerHtml).not.toContain('/recipeNeo/validate-all')
      expect(readerHtml).not.toContain('/recipeNeo/api/docs')
      expect(readerHtml).not.toContain('/recipeNeo/export-all')
    } finally {
      process.env.AUTH_ENABLED = 'false'
    }
  })
})
