import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUser, grantRole } from '@/auth/rbacService'
import { resetConfigCache } from '@/config'
import { closeDatabase } from '@/database/sqlite'
import { clearPugCompileCache } from '@/rendering/pugEngine'
import { createApp } from '@/server'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-dt-int-'))
const prevEnv = { ...process.env }
let app: ReturnType<typeof createApp>
let adminCookie = ''
let readerCookie = ''

function extractSessionCookie(res: Response): string {
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || '']
  for (const c of cookies) {
    const m = c.match(/rs_session=([^;]+)/)
    if (m) {
      return `rs_session=${m[1]}`
    }
  }
  return ''
}

beforeAll(async () => {
  process.env.APP_ENV = 'testing'
  process.env.RECIPES_DIR = tmpDir
  process.env.SQLITE_DB_PATH = ':memory:'
  process.env.GIT_ENABLED = 'false'
  process.env.AUTH_ENABLED = 'true'
  process.env.APP_PREFIX = ''
  resetConfigCache()
  clearPugCompileCache()
  app = createApp()

  const admin = await createUser({
    username: 'dt-admin',
    email: 'dt-admin@example.com',
    password: 'AdminPassword123!',
  })
  grantRole('user', admin.id, 'Super User', '/')

  const reader = await createUser({
    username: 'dt-reader',
    email: 'dt-reader@example.com',
    password: 'ReaderPassword123!',
  })
  grantRole('user', reader.id, 'Reader', '/')

  const { createSession } = await import('@/auth/rbacService')
  adminCookie = `rs_session=${createSession(admin.id)}`
  readerCookie = `rs_session=${createSession(reader.id)}`
})

afterAll(() => {
  closeDatabase()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  for (const key of ['APP_ENV', 'RECIPES_DIR', 'SQLITE_DB_PATH', 'GIT_ENABLED', 'AUTH_ENABLED', 'APP_PREFIX']) {
    if (prevEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = prevEnv[key]
    }
  }
  resetConfigCache()
  clearPugCompileCache()
})

describe('Integration: Devtools, /admin/accessibility & Component Classes', () => {
  it('enforces system:health on /admin/accessibility and hides devtools config from Readers', async () => {
    const readerDash = await app.handle(
      new Request('http://localhost/admin/accessibility', {
        headers: { Cookie: readerCookie },
      }),
    )
    expect(readerDash.status).toBe(403)

    const adminDash = await app.handle(
      new Request('http://localhost/admin/accessibility', {
        headers: { Cookie: adminCookie },
      }),
    )
    expect(adminDash.status).toBe(200)
    const adminHtml = await adminDash.text()
    expect(adminHtml).toContain('Accessibility Audit (WCAG 2.1 AA)')
    expect(adminHtml).toContain('id="devtools-runtime-config"')
    expect(adminHtml).toContain('devtools-loader.js')
    expect(adminHtml).toContain('class="recipeNeo page-admin admin-accessibility"')
    expect(adminHtml).not.toContain('data-src=')

    const readerHome = await app.handle(
      new Request('http://localhost/', { headers: { Cookie: readerCookie } }),
    )
    expect(readerHome.status).toBe(200)
    const readerHtml = await readerHome.text()
    expect(readerHtml).toContain('class="recipeNeo page-home"')
    expect(readerHtml).not.toContain('id="devtools-runtime-config"')
    expect(readerHtml).not.toContain('devtools-loader.js')
    expect(readerHtml).not.toContain('data-src=')
  })

  it('does not mount /api/dev/editor-bridge/* outside development', async () => {
    const res = await app.handle(
      new Request('http://localhost/api/dev/editor-bridge/status', {
        headers: { Cookie: adminCookie },
      }),
    )
    expect(res.status).toBe(404)
  })
})
