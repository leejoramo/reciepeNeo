import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addUserToGroup, createGroup, createUser, grantRole, listRbacOverview } from '@/auth/rbacService'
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

    // Before staffreader visits Combi Oven Descaling, Workspace Hub (/) lists it under New/Updated Content
    const hubRes = await app.handle(
      new Request('http://localhost/', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(hubRes.status).toBe(200)
    const hubHtml = await hubRes.text()
    expect(hubHtml).toContain('Updates')
    expect(hubHtml).toContain('Actions')
    expect(hubHtml).toContain('Sign-Off')
    expect(hubHtml).toContain('New/Updated Content')
    expect(hubHtml).toContain('Content Sections')
    expect(hubHtml).toContain('Combi Oven Descaling')

    // Visiting Combi Oven Descaling renders the procedure AND clears it from New/Updated Content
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

    const hubAfterVisit = await app.handle(
      new Request('http://localhost/', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    const hubAfterHtml = await hubAfterVisit.text()
    // Actions (Sign-Off) remains until fulfilled; visited doc moves out of New/Updated Content into Other Recent
    expect(hubAfterHtml).toContain('Sign-Off')
    expect(hubAfterHtml).not.toContain('New/Updated Content')
    expect(hubAfterHtml).toContain('Other Recent')
    expect(hubAfterHtml).toContain('Combi Oven Descaling')
  })

  it('supports /admin/navigation manager (RBAC + create section + system areas), co-located PDF attachments (/files/:section/*), and unified Ctrl+K search across all sections', async () => {
    const adminCsrf = generateCsrfToken(adminSession)

    // 1. Reader is blocked from /admin/navigation -> 403
    const forbiddenAdmin = await app.handle(
      new Request('http://localhost/admin/navigation', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(forbiddenAdmin.status).toBe(403)

    // 2. Super User loads /admin/navigation and creates a new "training" section
    const adminPage = await app.handle(
      new Request('http://localhost/admin/navigation', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(adminPage.status).toBe(200)
    const adminHtml = await adminPage.text()
    expect(adminHtml).toContain('Navigation &amp; Permissions')
    expect(adminHtml).toContain('Content Sections')
    expect(adminHtml).toContain('System &amp; Tools')
    expect(adminHtml).toContain('data-sortable-list="/admin/navigation/sections/reorder"')
    expect(adminHtml).toContain('Direct Permissions')

    const createSec = await app.handle(
      new Request('http://localhost/admin/navigation/sections/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({
          _csrf: adminCsrf,
          title: 'Training Guides',
          slug: 'training',
          icon: 'graduation-cap',
          pathStrategy: 'nested',
          view: 'tree',
          allowedTypes: 'page, procedure',
          navOrder: '55',
        }).toString(),
      }),
    )
    expect(createSec.status).toBe(302)

    // 2b. Reorder sections via POST /admin/navigation/sections/reorder
    const reorderRes = await app.handle(
      new Request('http://localhost/admin/navigation/sections/reorder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ order: ['training', 'blog', 'policies'] }),
      }),
    )
    expect(reorderRes.status).toBe(200)
    const reorderJson = (await reorderRes.json()) as { ok: boolean; order: string[] }
    expect(reorderJson.ok).toBe(true)
    expect(reorderJson.order[0]).toBe('training')

    // 2c. Grant & revoke a direct user permission on /training from /admin/navigation
    const grantRes = await app.handle(
      new Request('http://localhost/admin/navigation/grants', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({
          _csrf: adminCsrf,
          scopePath: '/training',
          cardId: 'sec-training',
          principal: 'user:2',
          roleName: 'Editor',
        }).toString(),
      }),
    )
    expect(grantRes.status).toBe(302)

    const afterGrantPage = await app.handle(
      new Request('http://localhost/admin/navigation?open=sec-training', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    const afterGrantHtml = await afterGrantPage.text()
    expect(afterGrantHtml).toContain('@staffreader')
    expect(afterGrantHtml).toContain('id="sec-training" data-sort-item="training" open')
    const revokeMatch = afterGrantHtml.match(/\/admin\/navigation\/grants\/(\d+)\/revoke/)
    expect(revokeMatch).not.toBeNull()

    const revokeRes = await app.handle(
      new Request(`http://localhost/admin/navigation/grants/${revokeMatch![1]}/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({ _csrf: adminCsrf, cardId: 'sec-training' }).toString(),
      }),
    )
    expect(revokeRes.status).toBe(302)

    // Non-admin:users cannot grant section permissions
    const readerCsrf = generateCsrfToken(readerSession)
    const forbiddenGrant = await app.handle(
      new Request('http://localhost/admin/navigation/grants', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': readerCsrf,
        },
        body: new URLSearchParams({
          _csrf: readerCsrf,
          scopePath: '/training',
          cardId: 'sec-training',
          principal: 'user:2',
          roleName: 'Editor',
        }).toString(),
      }),
    )
    expect(forbiddenGrant.status).toBe(403)

    const trainingPage = await app.handle(
      new Request('http://localhost/training', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(trainingPage.status).toBe(200)
    expect(await trainingPage.text()).toContain('Training Guides')

    // 3. Attach a PDF manual to the Operating Procedure and download via /files/operating/...
    const form = new FormData()
    form.set('_csrf', adminCsrf)
    form.set(
      'attachment',
      new File([new TextEncoder().encode('%PDF-1.4\n%test manual\n')], 'combi-manual.pdf', {
        type: 'application/pdf',
      }),
    )
    const uploadRes = await app.handle(
      new Request('http://localhost/operating/combi-oven-descaling/attachments', {
        method: 'POST',
        headers: {
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: form,
      }),
    )
    expect(uploadRes.status).toBe(302)

    const downloadRes = await app.handle(
      new Request('http://localhost/files/operating/combi-oven-descaling/combi-manual.pdf', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(downloadRes.status).toBe(200)
    expect(downloadRes.headers.get('content-type')).toBe('application/pdf')
    expect(downloadRes.headers.get('x-content-type-options')).toBe('nosniff')

    // 4. Unified Ctrl+K search index returns Blog, Policy, and Procedure items
    const searchRes = await app.handle(
      new Request('http://localhost/api/search/index', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(searchRes.status).toBe(200)
    const searchData = (await searchRes.json()) as {
      items: Array<{ type: string; title: string; url: string }>
    }
    const titles = searchData.items.map((i) => i.title)
    expect(titles).toContain('Holiday Prep Schedule')
    expect(titles).toContain('Allergen Handling')
    expect(titles).toContain('Combi Oven Descaling')
  })

  it('enforces CMS Manager vs Root Super User boundaries, non-escalation, last-Super-User guard, binary tool delegation, and /api/inventory canonical scoping', async () => {
    const adminCsrf = generateCsrfToken(adminSession)

    // Provision a CMS Manager user, an inventory-only user, and a privileged group
    const cmsMgr = await createUser({
      username: 'cmsmgr',
      email: 'cmsmgr@test.local',
      displayName: 'CMS Manager',
      password: 'Password123!',
    })
    grantRole('user', cmsMgr.id, 'CMS Manager', '/')
    const cmsMgrSession = await loginAs('cmsmgr', 'Password123!')
    const cmsMgrCsrf = generateCsrfToken(cmsMgrSession)

    const invOnly = await createUser({
      username: 'invclerk',
      email: 'invclerk@test.local',
      displayName: 'Inventory Clerk',
      password: 'Password123!',
    })
    grantRole('user', invOnly.id, 'Editor', '/inventory')
    const invSession = await loginAs('invclerk', 'Password123!')

    const rootGroup = createGroup('RootAdmins', 'Privileged group')
    grantRole('group', rootGroup.id, 'Super User', '/')

    // 1. /api/inventory/* canonical scope fix + requireAuth() on personal routes
    const invApiRes = await app.handle(
      new Request('http://localhost/api/inventory/items', {
        headers: { Cookie: `rs_session=${invSession}` },
      }),
    )
    expect(invApiRes.status).toBe(200)

    const invProfileRes = await app.handle(
      new Request('http://localhost/profile', {
        headers: { Cookie: `rs_session=${invSession}` },
      }),
    )
    expect(invProfileRes.status).toBe(200)

    const invNotifRes = await app.handle(
      new Request('http://localhost/notifications', {
        headers: { Cookie: `rs_session=${invSession}` },
      }),
    )
    expect(invNotifRes.status).toBe(200)

    // 2. Explicit binary tool delegation: grant Reader on /stats to staffreader
    const readerStatsBefore = await app.handle(
      new Request('http://localhost/stats', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(readerStatsBefore.status).toBe(403)

    const grantStatsRes = await app.handle(
      new Request('http://localhost/admin/navigation/grants', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({
          _csrf: adminCsrf,
          scopePath: '/stats',
          cardId: 'area-stats',
          principal: 'user:2',
          roleName: 'Reader',
        }).toString(),
      }),
    )
    expect(grantStatsRes.status).toBe(302)

    const readerStatsAfter = await app.handle(
      new Request('http://localhost/stats', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(readerStatsAfter.status).toBe(200)
    const statsHtml = await readerStatsAfter.text()
    expect(statsHtml).toContain('href="/stats"')
    expect(statsHtml).not.toContain('href="/validate-all"')

    // /validate-all and /export-all remain 403 for staffreader
    const readerAudit = await app.handle(
      new Request('http://localhost/validate-all', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(readerAudit.status).toBe(403)

    // Toggle showInNav off on Stats: link disappears from nav, route stays accessible
    const hideStatsRes = await app.handle(
      new Request('http://localhost/admin/navigation/areas/stats/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({ _csrf: adminCsrf }).toString(),
      }),
    )
    expect(hideStatsRes.status).toBe(302)
    const hiddenStatsPage = await app.handle(
      new Request('http://localhost/stats', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(hiddenStatsPage.status).toBe(200)
    expect(await hiddenStatsPage.text()).not.toContain('href="/stats" role="menuitem"')

    // 3. CMS Manager boundaries
    const mgrNav = await app.handle(
      new Request('http://localhost/admin/navigation', {
        headers: { Cookie: `rs_session=${cmsMgrSession}` },
      }),
    )
    expect(mgrNav.status).toBe(200)
    const mgrNavHtml = await mgrNav.text()
    expect(mgrNavHtml).toContain('id="area-inventory"')
    expect(mgrNavHtml).toContain('id="area-stats"')
    expect(mgrNavHtml).not.toContain('id="area-health"')
    expect(mgrNavHtml).not.toContain('id="area-logs"')
    expect(mgrNavHtml).not.toContain('id="area-export"')

    for (const rootOnlyPath of ['/admin/health', '/admin/logs', '/export-all']) {
      const res = await app.handle(
        new Request(`http://localhost${rootOnlyPath}`, {
          headers: { Cookie: `rs_session=${cmsMgrSession}` },
        }),
      )
      expect(res.status).toBe(403)
    }

    // CMS Manager cannot mint API tokens
    const mgrTokenRes = await app.handle(
      new Request('http://localhost/admin/tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${cmsMgrSession}`,
          'x-csrf-token': cmsMgrCsrf,
        },
        body: new URLSearchParams({ _csrf: cmsMgrCsrf, userId: '1', name: 'stolen' }).toString(),
      }),
    )
    expect(mgrTokenRes.status).toBe(403)

    // CMS Manager cannot grant Super User or CMS Manager
    const mgrEscalateRole = await app.handle(
      new Request('http://localhost/admin/grants', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${cmsMgrSession}`,
          'x-csrf-token': cmsMgrCsrf,
        },
        body: new URLSearchParams({
          _csrf: cmsMgrCsrf,
          principalType: 'user',
          principalId: String(cmsMgr.id),
          roleName: 'Super User',
          scopePath: '/',
        }).toString(),
      }),
    )
    expect(mgrEscalateRole.status).toBe(403)

    // CMS Manager cannot add themselves to a Super User group
    const mgrEscalateGroup = await app.handle(
      new Request('http://localhost/admin/groups/members', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${cmsMgrSession}`,
          'x-csrf-token': cmsMgrCsrf,
        },
        body: new URLSearchParams({
          _csrf: cmsMgrCsrf,
          userId: String(cmsMgr.id),
          groupId: String(rootGroup.id),
        }).toString(),
      }),
    )
    expect(mgrEscalateGroup.status).toBe(403)

    // CMS Manager cannot edit or deactivate Root Super User (user #1)
    const mgrDeactivateRoot = await app.handle(
      new Request('http://localhost/admin/users/1/toggle-active', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${cmsMgrSession}`,
          'x-csrf-token': cmsMgrCsrf,
        },
        body: new URLSearchParams({ _csrf: cmsMgrCsrf, active: '0' }).toString(),
      }),
    )
    expect(mgrDeactivateRoot.status).toBe(403)

    // CMS Manager cannot toggle showInNav on Health
    const mgrHideHealth = await app.handle(
      new Request('http://localhost/admin/navigation/areas/health/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${cmsMgrSession}`,
          'x-csrf-token': cmsMgrCsrf,
        },
        body: new URLSearchParams({ _csrf: cmsMgrCsrf, showInNav: '0' }).toString(),
      }),
    )
    expect(mgrHideHealth.status).toBe(403)

    // 4. Last-Super-User lockout guard: Root cannot revoke the last active Super User grant on /
    const overview = listRbacOverview()
    const rootUserGrant = overview.grants.find(
      (g) => g.principal_type === 'user' && g.principal_id === 1 && g.role_name === 'Super User',
    )
    expect(rootUserGrant).toBeDefined()
    const revokeLastRoot = await app.handle(
      new Request(`http://localhost/admin/grants/${rootUserGrant!.id}/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: new URLSearchParams({ _csrf: adminCsrf }).toString(),
      }),
    )
    expect(revokeLastRoot.status).toBe(302)
    // Grant must still exist!
    const afterAttempt = listRbacOverview()
    expect(afterAttempt.grants.some((g) => g.id === rootUserGrant!.id)).toBe(true)
  })

  it('supports "Require Confirmation on Save" in editors with group expansion, author self-exclusion, default note, and Draft visibility filtering', async () => {
    const adminCsrf = generateCsrfToken(adminSession)

    // Create a Kitchen group containing both the author (admin #1) and staffreader (#2)
    const kitchenGrp = createGroup('KitchenTeam', 'All kitchen staff')
    addUserToGroup(1, kitchenGrp.id)
    addUserToGroup(2, kitchenGrp.id)

    // 1. Editor page renders the collapsible Require Confirmation on Save panel
    const newPolicyForm = await app.handle(
      new Request('http://localhost/policies/new', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(newPolicyForm.status).toBe(200)
    const formHtml = await newPolicyForm.text()
    expect(formHtml).toContain('Publish with Confirmation')
    expect(formHtml).toContain('data-action="toggle-confirm-drawer"')
    expect(formHtml).toContain('data-confirm-drawer="true"')
    expect(formHtml).toContain('Publish &amp; Request Confirmation')
    expect(formHtml).toContain('name="confirmOnSave"')
    expect(formHtml).toContain('data-recipient-picker="true"')
    expect(formHtml).toContain('comment-picker-group-chip')
    expect(formHtml).toContain('comment-picker-user-pill')
    expect(formHtml).toContain('All Active Users')
    expect(formHtml).toContain('/static/js/recipient-picker.js')
    expect(formHtml).toContain('KitchenTeam')
    // Unified Media & Attachments dropzone is rendered in Edit mode
    expect(formHtml).toContain('enctype="multipart/form-data"')
    expect(formHtml).toContain('data-image-gallery-editor="true"')
    expect(formHtml).toContain('/static/js/image-gallery-editor.js')
    expect(formHtml).toContain('.pdf,.txt,.csv,.xlsx,.docx')

    // 2. Create a Published Policy with confirmOnSave=1 and KitchenTeam selected (blank note -> default prompt)
    const createPub = await app.handle(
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
          title: 'Knife Safety Rules',
          body: 'Always store knives on the magnetic strip.',
          workflowAction: 'Publish',
          confirmOnSave: '1',
          confirmGroups: String(kitchenGrp.id),
        }).toString(),
      }),
    )
    expect(createPub.status).toBe(302)
    const pubLocation = createPub.headers.get('location') || ''
    expect(pubLocation).toContain('/policies/knife-safety-rules')

    const pubView = await app.handle(
      new Request(`http://localhost${pubLocation}`, {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(pubView.status).toBe(200)
    const pubHtml = await pubView.text()
    // Default confirmation message created for staffreader, excluding author (admin) from group expansion
    expect(pubHtml).toContain('Please review and confirm you have read this document.')
    expect(pubHtml).toContain('staffreader')
    expect(pubHtml).not.toContain('data-confirm-user="admin"')
    // View mode hides Attachments section completely when 0 files are attached
    expect(pubHtml).not.toContain('cms-attachments-section')
    expect(pubHtml).not.toContain('Upload File')

    // 3. Create a Draft Policy with confirmOnSave=1 targeting staffreader (Reader) -> skipped because Reader cannot read Drafts
    const createDraft = await app.handle(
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
          title: 'Draft Freezer SOP',
          body: 'Work in progress.',
          workflowAction: 'Save Draft',
          confirmOnSave: '1',
          confirmUsers: 'staffreader',
        }).toString(),
      }),
    )
    expect(createDraft.status).toBe(302)
    const draftLoc = createDraft.headers.get('location') || ''
    const draftView = await app.handle(
      new Request(`http://localhost${draftLoc}`, {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(draftView.status).toBe(200)
    const draftHtml = await draftView.text()
    expect(draftHtml).not.toContain('Please review and confirm you have read this document.')

    // Homepage RBAC isolation: user granted Reader ONLY on /policies sees Policies items,
    // never /blog or /operating items or sections
    const policyOnlyUser = await createUser({
      username: 'policyreader',
      email: 'policyreader@test.local',
      displayName: 'Policy Reader',
      password: 'Password123!',
    })
    grantRole('user', policyOnlyUser.id, 'Reader', '/policies')
    const policySession = await loginAs('policyreader', 'Password123!')

    const scopedHome = await app.handle(
      new Request('http://localhost/', {
        headers: { Cookie: `rs_session=${policySession}` },
      }),
    )
    expect(scopedHome.status).toBe(200)
    const scopedHtml = await scopedHome.text()
    expect(scopedHtml).toContain('Knife Safety Rules')
    expect(scopedHtml).not.toContain('Draft Freezer SOP')
    expect(scopedHtml).not.toContain('Combi Oven Descaling')
    expect(scopedHtml).not.toContain('Holiday Prep Schedule')
    expect(scopedHtml).not.toContain('href="/operating"')
  })
})
