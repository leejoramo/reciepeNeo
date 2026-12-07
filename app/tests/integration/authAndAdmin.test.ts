import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUser, grantRole, listRbacOverview } from '@/auth/rbacService'
import { closeDatabase } from '@/database/sqlite'
import { generateCsrfToken } from '@/guards/csrf'
import { invalidateRecipeCache } from '@/modules/recipes/storage'
import { createApp } from '@/server'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-auth-int-'))
const prevEnv = { ...process.env }

let app: ReturnType<typeof createApp>

beforeAll(async () => {
  process.env.APP_ENV = 'testing'
  process.env.RECIPES_DIR = tmpDir
  process.env.SQLITE_DB_PATH = ':memory:'
  process.env.GIT_ENABLED = 'false'
  process.env.AUTH_ENABLED = 'true'
  process.env.APP_PREFIX = ''
  invalidateRecipeCache()
  app = createApp()

  const admin = await createUser({
    username: 'superadmin',
    email: 'super@example.com',
    displayName: 'Super Admin',
    password: 'AdminPassword123!',
  })
  grantRole('user', admin.id, 'Super User', '/')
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
})

/**
 * Helper: extracts `rs_session=<token>` from a Response's Set-Cookie header(s).
 */
function extractSessionToken(res: Response): string {
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || '']
  for (const c of cookies) {
    const match = c.match(/rs_session=([^;]+)/)
    if (match && match[1]) {
      return match[1]
    }
  }
  return ''
}

describe('Integration: /login, /logout & /admin/users RBAC CRUD', () => {
  it('rejects bad credentials with 401 and blocks open redirects on ?next=', async () => {
    const guestSeed = 'guest-seed-login-test'
    const csrf = generateCsrfToken(guestSeed)

    // Bad password -> 401
    const badRes = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': `guestCsrfToken=${guestSeed}`,
        },
        body: new URLSearchParams({
          identifier: 'superadmin',
          password: 'WrongPassword!',
          next: '/recipes',
          _csrf: csrf,
        }),
      }),
    )
    expect(badRes.status).toBe(401)
    expect(await badRes.text()).toContain('Invalid username/email or password.')

    // Valid login with malicious open-redirect `//evil.com` -> falls back safely to `/`
    const goodRes = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': `guestCsrfToken=${guestSeed}`,
        },
        body: new URLSearchParams({
          identifier: 'superadmin',
          password: 'AdminPassword123!',
          next: '//evil.com/phish',
          _csrf: csrf,
        }),
      }),
    )
    expect(goodRes.status).toBe(302)
    expect(goodRes.headers.get('location')).toBe('/')
    const sessionToken = extractSessionToken(goodRes)
    expect(sessionToken.length).toBeGreaterThan(20)
  })

  it('supports full /admin/users, /admin/groups, /admin/grants, revoke, and /logout lifecycle', async () => {
    // Sign in as superadmin
    const guestSeed = 'guest-seed-admin-crud'
    const loginRes = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': `guestCsrfToken=${guestSeed}`,
        },
        body: new URLSearchParams({
          identifier: 'super@example.com',
          password: 'AdminPassword123!',
          next: '/admin/users',
          _csrf: generateCsrfToken(guestSeed),
        }),
      }),
    )
    expect(loginRes.status).toBe(302)
    expect(loginRes.headers.get('location')).toBe('/admin/users')

    const sessionToken = extractSessionToken(loginRes)
    const sessionCsrf = generateCsrfToken(sessionToken)
    const authHeaders = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': `rs_session=${sessionToken}`,
    }

    // 1. Create a new user via POST /admin/users
    const createUserRes = await app.handle(
      new Request('http://localhost/admin/users', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({
          username: 'baker',
          email: 'baker@example.com',
          displayName: 'Head Baker',
          password: 'BakerPassword123!',
          _csrf: sessionCsrf,
        }),
      }),
    )
    expect(createUserRes.status).toBe(302)

    // 2. Create a group via POST /admin/groups
    const createGroupRes = await app.handle(
      new Request('http://localhost/admin/groups', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({
          name: 'PastryTeam',
          description: 'Dessert editors',
          _csrf: sessionCsrf,
        }),
      }),
    )
    expect(createGroupRes.status).toBe(302)

    const overview1 = listRbacOverview()
    const baker = overview1.users.find((u) => u.username === 'baker')
    const group = overview1.groups.find((g) => g.name === 'PastryTeam')
    expect(baker).toBeDefined()
    expect(group).toBeDefined()

    // 3. Add baker to PastryTeam
    const addMemberRes = await app.handle(
      new Request('http://localhost/admin/groups/members', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({
          userId: String(baker!.id),
          groupId: String(group!.id),
          _csrf: sessionCsrf,
        }),
      }),
    )
    expect(addMemberRes.status).toBe(302)

    // 4. Grant PastryTeam Editor role on /recipes/dessert
    const grantRes = await app.handle(
      new Request('http://localhost/admin/grants', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({
          principalType: 'group',
          principalId: String(group!.id),
          roleName: 'Editor',
          scopePath: '/recipes/dessert',
          _csrf: sessionCsrf,
        }),
      }),
    )
    expect(grantRes.status).toBe(302)

    const overview2 = listRbacOverview()
    const createdGrant = overview2.grants.find(
      (g) => g.principal_type === 'group' && g.principal_name === 'PastryTeam' && g.scope_path === '/recipes/dessert',
    )
    expect(createdGrant).toBeDefined()

    // 5. Revoke grant
    const revokeRes = await app.handle(
      new Request(`http://localhost/admin/grants/${createdGrant!.id}/revoke`, {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({ _csrf: sessionCsrf }),
      }),
    )
    expect(revokeRes.status).toBe(302)
    expect(listRbacOverview().grants.some((g) => g.id === createdGrant!.id)).toBe(false)

    // 5b. Create passwordless OIDC employee, deactivate/reactivate, remove from group, create & revoke API token
    const oidcEmpRes = await app.handle(
      new Request('http://localhost/admin/users', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({
          username: 'oidc-emp',
          email: 'oidc-emp@gmail.com',
          displayName: 'OIDC Employee',
          password: '',
          _csrf: sessionCsrf,
        }),
      }),
    )
    expect(oidcEmpRes.status).toBe(302)
    const oidcEmp = listRbacOverview().users.find((u) => u.username === 'oidc-emp')
    expect(oidcEmp).toBeDefined()
    expect(oidcEmp!.allow_local_password).toBe(0)

    const deactivateRes = await app.handle(
      new Request(`http://localhost/admin/users/${oidcEmp!.id}/toggle-active`, {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({ active: '0', _csrf: sessionCsrf }),
      }),
    )
    expect(deactivateRes.status).toBe(302)
    expect(listRbacOverview().users.find((u) => u.id === oidcEmp!.id)?.is_active).toBe(0)

    const removeMemberRes = await app.handle(
      new Request(`http://localhost/admin/groups/${group!.id}/members/${baker!.id}/remove`, {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({ _csrf: sessionCsrf }),
      }),
    )
    expect(removeMemberRes.status).toBe(302)
    expect(
      listRbacOverview().memberships.some((m) => m.user_id === baker!.id && m.group_id === group!.id),
    ).toBe(false)

    const tokenRes = await app.handle(
      new Request('http://localhost/admin/tokens', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({ userId: String(baker!.id), name: 'Baker CI', _csrf: sessionCsrf }),
      }),
    )
    expect(tokenRes.status).toBe(302)
    const createdToken = listRbacOverview().tokens.find((t) => t.name === 'Baker CI')
    expect(createdToken).toBeDefined()

    const revokeTokRes = await app.handle(
      new Request(`http://localhost/admin/tokens/${createdToken!.id}/revoke`, {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({ _csrf: sessionCsrf }),
      }),
    )
    expect(revokeTokRes.status).toBe(302)
    expect(listRbacOverview().tokens.some((t) => t.id === createdToken!.id)).toBe(false)

    // 6. Logout invalidates session
    const logoutRes = await app.handle(
      new Request('http://localhost/logout', {
        method: 'POST',
        headers: authHeaders,
        body: new URLSearchParams({ _csrf: sessionCsrf }),
      }),
    )
    expect(logoutRes.status).toBe(302)
    expect(logoutRes.headers.get('location')).toBe('/login')

    // Subsequent request with old session cookie is rejected/redirected
    const afterLogout = await app.handle(
      new Request('http://localhost/admin/users', {
        headers: { Cookie: `rs_session=${sessionToken}` },
      }),
    )
    expect(afterLogout.status).toBe(302)
    expect(afterLogout.headers.get('location')).toContain('/login')
  })

  it('enforces global default-deny across protected web/API routes while keeping allow-listed paths public', async () => {
    // Public allow-list paths must be reachable without a session
    for (const pub of ['/heartbeat', '/login', '/static/css/recipeserver.css']) {
      const res = await app.handle(new Request(`http://localhost${pub}`))
      expect(res.status).toBe(200)
    }

    // Protected web HTML routes must redirect to /login
    for (const webPath of [
      '/',
      '/recipes',
      '/recipes/new',
      '/search',
      '/stats',
      '/validate-all',
      '/export-all',
      '/admin/users',
    ]) {
      const res = await app.handle(new Request(`http://localhost${webPath}`))
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toContain('/login')
    }

    // Protected API routes must return 401 JSON
    for (const apiPath of ['/api/info', '/api/recipes', '/api/search/index']) {
      const res = await app.handle(new Request(`http://localhost${apiPath}`))
      expect(res.status).toBe(401)
    }
  })

  it('rejects _csrf in query string and rejects pre-login guest CSRF token after sign-in', async () => {
    const guestSeed = 'guest-seed-csrf-hardening'
    const guestCsrf = generateCsrfToken(guestSeed)

    // 1. Query-string ?_csrf= must be rejected on POST /login
    const queryCsrfRes = await app.handle(
      new Request(`http://localhost/login?_csrf=${guestCsrf}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': `guestCsrfToken=${guestSeed}`,
        },
        body: new URLSearchParams({
          identifier: 'superadmin',
          password: 'AdminPassword123!',
        }),
      }),
    )
    expect(queryCsrfRes.status).toBe(403)

    // 2. Sign in legitimately and verify guestCsrf no longer works for authenticated POST
    const loginRes = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': `guestCsrfToken=${guestSeed}`,
        },
        body: new URLSearchParams({
          identifier: 'superadmin',
          password: 'AdminPassword123!',
          _csrf: guestCsrf,
        }),
      }),
    )
    expect(loginRes.status).toBe(302)
    const sessionToken = extractSessionToken(loginRes)

    const staleGuestRes = await app.handle(
      new Request('http://localhost/admin/groups', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': `rs_session=${sessionToken}; guestCsrfToken=${guestSeed}`,
        },
        body: new URLSearchParams({
          name: 'ShouldFail',
          _csrf: guestCsrf,
        }),
      }),
    )
    expect(staleGuestRes.status).toBe(403)
  })

  it('hides Draft/Archived recipes from Readers and enforces workflow & baseRevision on REST PUT', async () => {
    // Seed one Published and one Draft recipe inside tmpDir
    fs.mkdirSync(path.join(tmpDir, 'breakfast', 'pancakes'), { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, 'breakfast', 'pancakes', 'pancakes.md'),
      `---
status: published
author: superadmin
---

# Pancakes

## Ingredients

- *1 cup* flour

## Instructions

1. Griddle.
`,
      'utf-8',
    )
    fs.mkdirSync(path.join(tmpDir, 'breakfast', 'secret-draft'), { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, 'breakfast', 'secret-draft', 'secret-draft.md'),
      `---
status: draft
author: superadmin
---

# Secret Draft

## Ingredients

- *1* secret

## Instructions

1. Wait.
`,
      'utf-8',
    )
    invalidateRecipeCache()

    // Reader on /recipes sees Published but NOT Draft in /api/recipes or GET /recipes/...
    const reader = await createUser({
      username: 'reader-vis',
      email: 'reader-vis@example.com',
      password: 'ReaderPassword123!',
    })
    grantRole('user', reader.id, 'Reader', '/recipes')
    const { createApiToken } = await import('@/auth/rbacService')
    const { token: readerApiTok } = createApiToken(reader.id, 'Reader Token')

    const listRes = await app.handle(
      new Request('http://localhost/api/recipes', { headers: { 'x-api-key': readerApiTok } }),
    )
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { recipes: Array<{ id: string }> }
    expect(listJson.recipes.some((r) => r.id === 'breakfast/pancakes')).toBe(true)
    expect(listJson.recipes.some((r) => r.id === 'breakfast/secret-draft')).toBe(false)

    const draftViewRes = await app.handle(
      new Request('http://localhost/api/recipes/breakfast/secret-draft', {
        headers: { 'x-api-key': readerApiTok },
      }),
    )
    expect(draftViewRes.status).toBe(404)

    // Super User PUT with stale baseRevision returns 409 Conflict
    const adminRow = listRbacOverview().users.find((u) => u.username === 'superadmin')!
    const { token: adminApiTok } = createApiToken(adminRow.id, 'Admin Token')
    const conflictRes = await app.handle(
      new Request('http://localhost/api/recipes/breakfast/pancakes', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-api-key': adminApiTok },
        body: JSON.stringify({
          title: 'Stale Update',
          baseRevision: '0000000000000000',
        }),
      }),
    )
    expect(conflictRes.status).toBe(409)
  })
})
