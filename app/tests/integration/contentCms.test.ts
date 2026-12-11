import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUser, grantRole } from '@/auth/rbacService'
import { resetConfigCache } from '@/config'
import { writeFolderConfig } from '@/content/sectionRegistry'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import { generateCsrfToken } from '@/guards/csrf'
import { createApp } from '@/server'

let tmpContentDir = ''
let prevEnv: Record<string, string | undefined> = {}
let app: ReturnType<typeof createApp>
let adminSession = ''
let readerSession = ''

async function loginAs(identifier: string, password: string): Promise<string> {
  const seed = `seed-${identifier}`
  const csrf = generateCsrfToken(seed)
  const loginRes = await app.handle(
    new Request('http://localhost/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `guestCsrfToken=${seed}`,
      },
      body: new URLSearchParams({ _csrf: csrf, identifier, password, next: '/' }).toString(),
    }),
  )
  const cookies = typeof loginRes.headers.getSetCookie === 'function'
    ? loginRes.headers.getSetCookie()
    : [loginRes.headers.get('set-cookie') || '']
  for (const c of cookies) {
    const match = c.match(/rs_session=([^;]+)/)
    if (match && match[1]) {
      return match[1]
    }
  }
  throw new Error(`Login failed for ${identifier} (status ${loginRes.status})`)
}

describe('Integration: Plone-Lite Multi-Content CMS (Blog, Policies, Procedures, Display Views, RBAC)', () => {
  beforeAll(async () => {
    tmpContentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-cms-int-'))
    prevEnv = {
      CONTENT_DIR: process.env.CONTENT_DIR,
      RECIPES_DIR: process.env.RECIPES_DIR,
      SQLITE_DB_PATH: process.env.SQLITE_DB_PATH,
      AUTH_ENABLED: process.env.AUTH_ENABLED,
      GIT_ENABLED: process.env.GIT_ENABLED,
      APP_PREFIX: process.env.APP_PREFIX,
    }

    process.env.CONTENT_DIR = tmpContentDir
    process.env.RECIPES_DIR = path.join(tmpContentDir, 'recipes')
    process.env.SQLITE_DB_PATH = ':memory:'
    process.env.AUTH_ENABLED = 'true'
    process.env.GIT_ENABLED = 'false'
    process.env.APP_PREFIX = ''
    resetConfigCache()

    closeDatabase()
    runMigrations(getDatabase())

    // Seed sections
    await writeFolderConfig(
      path.join(tmpContentDir, 'recipes'),
      { title: 'Recipes', view: 'cards', pathStrategy: 'category', allowedTypes: ['recipe'], navOrder: 10 },
      'Seed recipes',
      undefined,
      tmpContentDir,
    )
    await writeFolderConfig(
      path.join(tmpContentDir, 'blog'),
      { title: 'Blog', view: 'journal', pathStrategy: 'date', allowedTypes: ['blog-entry'], navOrder: 20 },
      'Seed blog',
      undefined,
      tmpContentDir,
    )
    await writeFolderConfig(
      path.join(tmpContentDir, 'policies'),
      { title: 'Policies', view: 'tree', pathStrategy: 'nested', allowedTypes: ['page'], navOrder: 30 },
      'Seed policies',
      undefined,
      tmpContentDir,
    )
    await writeFolderConfig(
      path.join(tmpContentDir, 'operating'),
      { title: 'Operating', view: 'tree', pathStrategy: 'nested', allowedTypes: ['procedure', 'page'], navOrder: 40 },
      'Seed operating',
      undefined,
      tmpContentDir,
    )

    const admin = await createUser({
      username: 'cmsadmin',
      email: 'admin@example.com',
      displayName: 'CMS Admin',
      password: 'Password123!',
    })
    const reader = await createUser({
      username: 'staffreader',
      email: 'staff@example.com',
      displayName: 'Staff Reader',
      password: 'Password123!',
    })
    grantRole('user', admin.id, 'Super User', '/')
    grantRole('user', reader.id, 'Reader', '/')

    app = createApp()
    adminSession = await loginAs('cmsadmin', 'Password123!')
    readerSession = await loginAs('staffreader', 'Password123!')
  })

  afterAll(() => {
    closeDatabase()
    fs.rmSync(tmpContentDir, { recursive: true, force: true })
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
    resetConfigCache()
  })

  it('creates and publishes a date-based Blog entry under /blog/YYYY/MM/<slug> and supports journal_full & slideshow preview', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const createRes = await app.handle(
      new Request('http://localhost/blog/new', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({
          _csrf: adminCsrf,
          contentType: 'blog-entry',
          title: 'Holiday Prep Schedule',
          publishedAt: '2026-12-11',
          summary: 'Kitchen hours and prep milestones for December.',
          tags: 'holiday, schedule',
          body: 'We start **baking** at 6am sharp.',
          workflowAction: 'Publish',
        }).toString(),
      }),
    )
    expect(createRes.status).toBe(302)
    expect(createRes.headers.get('location')).toBe('/blog/2026/12/holiday-prep-schedule')

    // Journal summary view
    const journalRes = await app.handle(
      new Request('http://localhost/blog', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(journalRes.status).toBe(200)
    const journalHtml = await journalRes.text()
    expect(journalHtml).toContain('Holiday Prep Schedule')
    expect(journalHtml).toContain('Dec 2026 (1)')

    // Journal full view preview (?view=journal_full)
    const fullRes = await app.handle(
      new Request('http://localhost/blog?view=journal_full', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(fullRes.status).toBe(200)
    expect(await fullRes.text()).toContain('<strong>baking</strong>')

    // Item slideshow preview (?view=slideshow)
    const slideRes = await app.handle(
      new Request('http://localhost/blog/2026/12/holiday-prep-schedule?view=slideshow', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(slideRes.status).toBe(200)
    expect(await slideRes.text()).toContain('cms-slideshow-view')
  })

  it('enforces content:manage on + New Folder, creates nested Policy pages, supports Confirmations via /api/comments/item, and renders Procedure safety callout', async () => {
    const readerCsrf = generateCsrfToken(readerSession)
    const adminCsrf = generateCsrfToken(adminSession)

    // Reader cannot create a folder -> 403
    const forbiddenFolder = await app.handle(
      new Request('http://localhost/policies/new-folder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': readerCsrf,
        },
        body: new URLSearchParams({ _csrf: readerCsrf, parentPath: '', title: 'Unauthorized' }).toString(),
      }),
    )
    expect(forbiddenFolder.status).toBe(403)

    // Admin creates nested folder /policies/food-safety
    const okFolder = await app.handle(
      new Request('http://localhost/policies/new-folder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({ _csrf: adminCsrf, parentPath: '', title: 'Food Safety' }).toString(),
      }),
    )
    expect(okFolder.status).toBe(302)
    expect(okFolder.headers.get('location')).toBe('/policies/food-safety')

    // Admin publishes nested Policy page inside /policies/food-safety
    const policyRes = await app.handle(
      new Request('http://localhost/policies/new', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({
          _csrf: adminCsrf,
          contentType: 'page',
          folderPath: 'food-safety',
          title: 'Allergen Handling',
          summary: 'Strict separation of nut ingredients.',
          effectiveDate: '2026-01-01',
          body: 'Always sanitize surfaces before prep.',
          workflowAction: 'Publish',
        }).toString(),
      }),
    )
    expect(policyRes.status).toBe(302)
    expect(policyRes.headers.get('location')).toBe('/policies/food-safety/allergen-handling')

    // Post a Confirmation comment on the nested Policy via /api/comments/item
    const confRes = await app.handle(
      new Request(
        'http://localhost/api/comments/item?section=policies&id=food-safety/allergen-handling',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${adminSession}`,
            'x-csrf-token': adminCsrf,
          },
          body: JSON.stringify({
            body: 'Please confirm you read the updated allergen policy.',
            commentType: 'confirmation',
            targetUsernames: ['staffreader'],
          }),
        },
      ),
    )
    expect(confRes.status).toBe(201)

    // Admin creates an Operating Procedure with safety callout
    const procRes = await app.handle(
      new Request('http://localhost/operating/new', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({
          _csrf: adminCsrf,
          contentType: 'procedure',
          folderPath: '',
          title: 'Combi Oven Descaling',
          equipmentOrArea: 'Rational Combi Oven',
          frequency: 'Weekly',
          toolsRequired: 'Descaling tablets, gloves',
          safetyNotes: 'Wear **nitrile gloves** and eye protection.',
          body: '1. Cool oven below 120F.\n2. Run CleanJet cycle.',
          workflowAction: 'Publish',
        }).toString(),
      }),
    )
    expect(procRes.status).toBe(302)

    const procView = await app.handle(
      new Request('http://localhost/operating/combi-oven-descaling', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(procView.status).toBe(200)
    const procHtml = await procView.text()
    expect(procHtml).toContain('Rational Combi Oven')
    expect(procHtml).toContain('cms-safety-callout')
    expect(procHtml).toContain('<strong>nitrile gloves</strong>')

    // Workspace Hub (/) shows Action Needed confirmation, Recent Blog Posts, Content Sections, and Recent Updates
    const hubRes = await app.handle(
      new Request('http://localhost/', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(hubRes.status).toBe(200)
    const hubHtml = await hubRes.text()
    expect(hubHtml).toContain('Action Needed')
    expect(hubHtml).toContain('Recent Blog Posts')
    expect(hubHtml).toContain('Holiday Prep Schedule')
    expect(hubHtml).toContain('Content Sections')
    expect(hubHtml).toContain('Combi Oven Descaling')
  })
})
