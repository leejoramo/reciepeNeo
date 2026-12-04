import { afterAll, describe, expect, it } from 'bun:test'
import {
  addUserToGroup,
  createGroup,
  createSession,
  createUser,
  deleteSession,
  getUserBySessionToken,
  grantRole,
  resolveScopedAccess,
  scopeMatchesPath,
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
    expect(onRecipes.permissions.has('recipes:write')).toBe(true)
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
})
