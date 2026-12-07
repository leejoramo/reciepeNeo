import { afterAll, describe, expect, it } from 'bun:test'
import { listRecentAuditLogs, recordAuditEvent } from '@/auth/auditService'
import {
  buildOidcAuthorizationUrl,
  generatePkcePair,
  resolvePreProvisionedOidcUser,
} from '@/auth/oidcService'
import {
  addUserToGroup,
  createApiToken,
  createGroup,
  createSession,
  createUser,
  deleteSession,
  getUserByApiToken,
  getUserBySessionToken,
  grantRole,
  removeUserFromGroup,
  resolveScopedAccess,
  revokeApiToken,
  scopeMatchesPath,
  setUserActive,
  verifyUserCredentials,
} from '@/auth/rbacService'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import { getEffectiveRolesForItem } from '@/guards/auth'

afterAll(() => {
  closeDatabase()
})

describe('Plone-Lite Scoped RBAC & Sessions', () => {
  it('enforces path-boundary prefix inheritance in scopeMatchesPath', () => {
    expect(scopeMatchesPath('/', '/recipes/breakfast/pancakes')).toBe(true)
    expect(scopeMatchesPath('/recipes', '/recipes')).toBe(true)
    expect(scopeMatchesPath('/recipes', '/recipes/breakfast/pancakes')).toBe(true)
    expect(scopeMatchesPath('/recipes', '/recipes2')).toBe(false)
    expect(scopeMatchesPath('/recipes', '/blog/welcome')).toBe(false)
  })

  it('creates Argon2id users, manages sessions, and resolves group-inherited scoped roles', async () => {
    const db = getDatabase(':memory:')
    runMigrations(db)

    const alice = await createUser(
      { username: 'alice', email: 'alice@example.com', displayName: 'Alice', password: 'SuperSecretPassword!' },
      db,
    )

    const badLogin = await verifyUserCredentials('alice', 'wrong-password', db)
    expect(badLogin).toBeNull()

    const goodLogin = await verifyUserCredentials('alice@example.com', 'SuperSecretPassword!', db)
    expect(goodLogin?.username).toBe('alice')

    // Session lifecycle
    const token = createSession(alice.id, db)
    expect(getUserBySessionToken(token, db)?.username).toBe('alice')
    deleteSession(token, db)
    expect(getUserBySessionToken(token, db)).toBeNull()

    // Plone-Lite scoped grant: Kitchen group gets Editor on /recipes only
    const kitchen = createGroup('Kitchen', 'Recipe editors', db)
    addUserToGroup(alice.id, kitchen.id, db)
    grantRole('group', kitchen.id, 'Editor', '/recipes', db)

    const onRecipes = resolveScopedAccess(alice.id, '/recipes/dessert/creme-brulee', db)
    expect(onRecipes.groups).toEqual(['Kitchen'])
    expect(onRecipes.roles).toContain('Editor')
    expect(onRecipes.permissions.has('content:edit')).toBe(true)
    expect(onRecipes.permissions.has('recipes:write')).toBe(false)
    expect(onRecipes.permissions.has('admin:users')).toBe(false)

    // Same user has NO roles on /blog
    const onBlog = resolveScopedAccess(alice.id, '/blog/first-post', db)
    expect(onBlog.roles).toEqual([])
    expect(onBlog.permissions.size).toBe(0)

    // Dynamic Owner role on authored item
    const mockUser = {
      id: alice.id,
      username: alice.username,
      email: alice.email,
      displayName: alice.display_name,
      groups: onRecipes.groups,
      roles: ['Writer'],
      permissions: new Set<'content:read'>(['content:read']),
    }
    expect(getEffectiveRolesForItem(mockUser, 'alice', false)).toContain('Owner')
    expect(getEffectiveRolesForItem(mockUser, 'bob', false)).not.toContain('Owner')
    expect(getEffectiveRolesForItem(mockUser, null, true)).toContain('Owner')
  })

  it('supports passwordless OIDC pre-provisioning, strict allow-list, offboarding, user-bound API tokens, and audit logs', async () => {
    const db = getDatabase(':memory:')
    runMigrations(db)

    // 1. Pre-provision a passwordless OIDC-only employee
    const emp = await createUser(
      { username: 'carol', email: 'carol@gmail.com', displayName: 'Carol Chef' },
      db,
    )
    expect(emp.allow_local_password).toBe(0)
    expect(await verifyUserCredentials('carol', 'any-password', db)).toBeNull()

    // 2. PKCE & OIDC URL builder
    const pkce = generatePkcePair()
    expect(pkce.state.length).toBe(32)
    expect(pkce.codeVerifier.length).toBeGreaterThan(30)
    const authUrl = buildOidcAuthorizationUrl({
      discovery: {
        issuer: 'https://idp.example.com',
        authorization_endpoint: 'https://idp.example.com/authorize',
        token_endpoint: 'https://idp.example.com/token',
      },
      clientId: 'client-123',
      redirectUri: 'https://recipes.example.com/auth/oidc/callback',
      scopes: 'openid email profile',
      state: pkce.state,
      codeChallenge: pkce.codeChallenge,
    })
    expect(authUrl).toContain('code_challenge_method=S256')
    expect(authUrl).toContain(`state=${pkce.state}`)

    // 3. Unknown OIDC user is strictly denied (zero auto-signup)
    expect(
      resolvePreProvisionedOidcUser(
        { issuer: 'https://idp.example.com', subject: 'sub-stranger', email: 'stranger@gmail.com' },
        db,
      ),
    ).toBeNull()

    // 4. Pre-provisioned employee binds (issuer, sub) on first OIDC login
    const bound = resolvePreProvisionedOidcUser(
      { issuer: 'https://idp.example.com', subject: 'sub-carol-1', email: 'carol@gmail.com' },
      db,
    )
    expect(bound?.id).toBe(emp.id)

    // Subsequent lookup succeeds by (issuer, sub) even if email changes
    const bySub = resolvePreProvisionedOidcUser(
      { issuer: 'https://idp.example.com', subject: 'sub-carol-1', email: 'new-carol@gmail.com' },
      db,
    )
    expect(bySub?.id).toBe(emp.id)

    // 5. User-bound API token inherits owning user & revokes cleanly
    const { id: tokenId, token: rawApiToken } = createApiToken(emp.id, 'Sync Script', null, db)
    expect(rawApiToken.startsWith('rs_tok_')).toBe(true)
    expect(getUserByApiToken(rawApiToken, db)?.username).toBe('carol')

    // 6. Offboarding (setUserActive false) immediately kills sessions, API tokens, and OIDC access
    const sessionTok = createSession(emp.id, db)
    expect(getUserBySessionToken(sessionTok, db)?.username).toBe('carol')
    setUserActive(emp.id, false, db)
    expect(getUserBySessionToken(sessionTok, db)).toBeNull()
    expect(getUserByApiToken(rawApiToken, db)).toBeNull()
    expect(
      resolvePreProvisionedOidcUser(
        { issuer: 'https://idp.example.com', subject: 'sub-carol-1', email: 'carol@gmail.com' },
        db,
      ),
    ).toBeNull()

    // Reactivate + revoke token + group removal + audit log
    setUserActive(emp.id, true, db)
    expect(getUserByApiToken(rawApiToken, db)?.username).toBe('carol')
    revokeApiToken(tokenId, db)
    expect(getUserByApiToken(rawApiToken, db)).toBeNull()

    const g = createGroup('LineCooks', '', db)
    addUserToGroup(emp.id, g.id, db)
    expect(resolveScopedAccess(emp.id, '/', db).groups).toEqual(['LineCooks'])
    removeUserFromGroup(emp.id, g.id, db)
    expect(resolveScopedAccess(emp.id, '/', db).groups).toEqual([])

    recordAuditEvent(
      { actorUserId: emp.id, actorUsername: 'carol', eventType: 'oidc_login_success', target: 'idp' },
      db,
    )
    const logs = listRecentAuditLogs(10, db)
    expect(logs.some((l) => l.event_type === 'oidc_login_success' && l.actor_username === 'carol')).toBe(true)
  })
})
