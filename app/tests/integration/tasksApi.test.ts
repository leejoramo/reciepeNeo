import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSession, createUser, grantRole } from '@/auth/rbacService'
import { resetConfigCache } from '@/config'
import { closeDatabase } from '@/database/sqlite'
import { generateCsrfToken } from '@/guards/csrf'
import { createInventoryItem } from '@/modules/inventory/inventoryService'
import { createApp } from '@/server'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-tasks-int-'))
const prevEnv: Record<string, string | undefined> = {}

let app: ReturnType<typeof createApp>
let readerSession = ''
let readerCsrf = ''
let writerSession = ''
let writerCsrf = ''
let editorSession = ''
let editorCsrf = ''
let publisherSession = ''
let publisherCsrf = ''
let writerId = 0

function authHeaders(session: string, csrf: string, json = true): Record<string, string> {
  return {
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    Cookie: `rs_session=${session}`,
    'x-csrf-token': csrf,
  }
}

beforeAll(async () => {
  for (const key of ['AUTH_ENABLED', 'SQLITE_DB_PATH', 'CONTENT_DIR', 'RECIPES_DIR', 'APP_PREFIX', 'GIT_ENABLED', 'APP_ENV']) {
    prevEnv[key] = process.env[key]
  }
  process.env.AUTH_ENABLED = 'true'
  process.env.APP_ENV = 'testing'
  process.env.GIT_ENABLED = 'false'
  process.env.APP_PREFIX = ''
  process.env.SQLITE_DB_PATH = path.join(tmpRoot, 'tasks-test.sqlite')
  process.env.CONTENT_DIR = path.join(tmpRoot, 'content')
  process.env.RECIPES_DIR = path.join(tmpRoot, 'content', 'recipes')
  fs.mkdirSync(process.env.RECIPES_DIR, { recursive: true })
  resetConfigCache()
  closeDatabase()

  app = createApp()

  const r = await createUser({ username: 'treader', email: 'tr@t.local', password: 'Password123!' })
  const w = await createUser({ username: 'twriter', email: 'tw@t.local', password: 'Password123!' })
  const e = await createUser({ username: 'teditor', email: 'te@t.local', password: 'Password123!' })
  const p = await createUser({ username: 'tpub', email: 'tp@t.local', password: 'Password123!' })
  writerId = w.id

  grantRole('user', r.id, 'Reader', '/tasks')
  grantRole('user', w.id, 'Writer', '/tasks')
  grantRole('user', e.id, 'Editor', '/tasks')
  grantRole('user', p.id, 'Publisher', '/tasks')

  readerSession = createSession(r.id)
  readerCsrf = generateCsrfToken(readerSession)
  writerSession = createSession(w.id)
  writerCsrf = generateCsrfToken(writerSession)
  editorSession = createSession(e.id)
  editorCsrf = generateCsrfToken(editorSession)
  publisherSession = createSession(p.id)
  publisherCsrf = generateCsrfToken(publisherSession)
})

afterAll(() => {
  closeDatabase()
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }
  resetConfigCache()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('Integration: Tasks API & RBAC Ladder (/api/tasks/*)', () => {
  it('enforces Reader -> Writer -> Editor -> Publisher permissions cleanly', async () => {
    // 1. Reader can read Today & Badge, but gets 403 on mutations
    const todayRes = await app.handle(
      new Request('http://localhost/api/tasks/today', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(todayRes.status).toBe(200)

    const readerCreate = await app.handle(
      new Request('http://localhost/api/tasks/items', {
        method: 'POST',
        headers: authHeaders(readerSession, readerCsrf),
        body: JSON.stringify({ title: 'Should fail' }),
      }),
    )
    expect(readerCreate.status).toBe(403)

    // 2. Publisher creates a manual template, a staff-startable on-demand template, and a lead-only on-demand template
    const pubTplRes = await app.handle(
      new Request('http://localhost/api/tasks/templates', {
        method: 'POST',
        headers: authHeaders(publisherSession, publisherCsrf),
        body: JSON.stringify({
          title: 'Opening Shift',
          category: 'shift',
          shiftWindow: 'opening',
          scheduleType: 'daily',
          bulkText: '- Turn on ovens\n- Brew coffee',
        }),
      }),
    )
    expect(pubTplRes.status).toBe(201)

    const staffStartTpl = (await (
      await app.handle(
        new Request('http://localhost/api/tasks/templates', {
          method: 'POST',
          headers: authHeaders(publisherSession, publisherCsrf),
          body: JSON.stringify({
            title: 'Spill Cleanup',
            scheduleType: 'on_demand',
            staffCanStart: true,
            items: [{ title: 'Mop floor' }],
          }),
        }),
      )
    ).json()) as { template: { id: number } }

    const leadOnlyTpl = (await (
      await app.handle(
        new Request('http://localhost/api/tasks/templates', {
          method: 'POST',
          headers: authHeaders(publisherSession, publisherCsrf),
          body: JSON.stringify({
            title: 'Health Inspection Prep',
            scheduleType: 'on_demand',
            staffCanStart: false,
            items: [{ title: 'Check sanitizer' }],
          }),
        }),
      )
    ).json()) as { template: { id: number } }

    // 3. Writer cannot create templates (403) or assign tasks to others (403) or start lead-only on-demand (403)
    const writerTpl = await app.handle(
      new Request('http://localhost/api/tasks/templates', {
        method: 'POST',
        headers: authHeaders(writerSession, writerCsrf),
        body: JSON.stringify({ title: 'Nope' }),
      }),
    )
    expect(writerTpl.status).toBe(403)

    const writerAssign = await app.handle(
      new Request('http://localhost/api/tasks/items', {
        method: 'POST',
        headers: authHeaders(writerSession, writerCsrf),
        body: JSON.stringify({ title: 'Assigned', assigneeUserId: writerId }),
      }),
    )
    expect(writerAssign.status).toBe(403)

    const writerLeadStart = await app.handle(
      new Request(`http://localhost/api/tasks/templates/${leadOnlyTpl.template.id}/start`, {
        method: 'POST',
        headers: authHeaders(writerSession, writerCsrf),
      }),
    )
    expect(writerLeadStart.status).toBe(403)

    // Writer CAN start staff-startable on-demand checklist, quick-add open tasks, and submit par spot counts (even without inventory:write!)
    const writerStaffStart = await app.handle(
      new Request(`http://localhost/api/tasks/templates/${staffStartTpl.template.id}/start`, {
        method: 'POST',
        headers: authHeaders(writerSession, writerCsrf),
      }),
    )
    expect(writerStaffStart.status).toBe(201)

    const writerQuickAdd = await app.handle(
      new Request('http://localhost/api/tasks/items', {
        method: 'POST',
        headers: authHeaders(writerSession, writerCsrf),
        body: JSON.stringify({ title: 'Wipe counter' }),
      }),
    )
    expect(writerQuickAdd.status).toBe(201)

    // Par check spot count works for Writer without inventory:write
    const syrup = createInventoryItem({
      name: 'Caramel Syrup',
      itemType: 'prepared',
      baseUnit: 'each',
      initialQty: 1,
      parQty: 4,
    })
    const parTaskRes = await app.handle(
      new Request('http://localhost/api/tasks/items', {
        method: 'POST',
        headers: authHeaders(writerSession, writerCsrf),
        body: JSON.stringify({
          title: 'Caramel Syrup',
          kind: 'par_check',
          inventoryItemId: syrup.id,
        }),
      }),
    )
    const parTask = (await parTaskRes.json()) as { item: { id: number; version: number } }
    const spotRes = await app.handle(
      new Request(`http://localhost/api/tasks/items/${parTask.item.id}/state`, {
        method: 'PUT',
        headers: authHeaders(writerSession, writerCsrf),
        body: JSON.stringify({ state: 'prep_added', version: parTask.item.version, spotCount: 1, batches: 1 }),
      }),
    )
    expect(spotRes.status).toBe(200)

    // 4. Editor CAN assign tasks and start lead-only on-demand checklists, but cannot edit templates (403)
    const edAssign = await app.handle(
      new Request('http://localhost/api/tasks/items', {
        method: 'POST',
        headers: authHeaders(editorSession, editorCsrf),
        body: JSON.stringify({ title: 'Prep scones', assigneeUserId: writerId }),
      }),
    )
    expect(edAssign.status).toBe(201)

    const edStart = await app.handle(
      new Request(`http://localhost/api/tasks/templates/${leadOnlyTpl.template.id}/start`, {
        method: 'POST',
        headers: authHeaders(editorSession, editorCsrf),
      }),
    )
    expect(edStart.status).toBe(201)

    const edTpl = await app.handle(
      new Request('http://localhost/api/tasks/templates', {
        method: 'POST',
        headers: authHeaders(editorSession, editorCsrf),
        body: JSON.stringify({ title: 'Forbidden for Editor' }),
      }),
    )
    expect(edTpl.status).toBe(403)

    // 5. Writer's badge now reflects the 1 assigned task
    const badgeRes = await app.handle(
      new Request('http://localhost/api/tasks/badge', {
        headers: { Cookie: `rs_session=${writerSession}` },
      }),
    )
    expect(((await badgeRes.json()) as { count: number }).count).toBe(1)

    // 6. SSR web views render cleanly with HTTP 200
    const ssrTasks = await app.handle(
      new Request('http://localhost/tasks', {
        headers: { Cookie: `rs_session=${writerSession}` },
      }),
    )
    expect(ssrTasks.status).toBe(200)
    expect(await ssrTasks.text()).toContain('data-tasks-page="today"')

    const ssrHistory = await app.handle(
      new Request('http://localhost/tasks/history', {
        headers: { Cookie: `rs_session=${writerSession}` },
      }),
    )
    expect(ssrHistory.status).toBe(200)

    const ssrTemplates = await app.handle(
      new Request('http://localhost/tasks/templates', {
        headers: { Cookie: `rs_session=${publisherSession}` },
      }),
    )
    expect(ssrTemplates.status).toBe(200)

    const ssrNewTemplate = await app.handle(
      new Request('http://localhost/tasks/templates/new', {
        headers: { Cookie: `rs_session=${publisherSession}` },
      }),
    )
    expect(ssrNewTemplate.status).toBe(200)
  })
})
