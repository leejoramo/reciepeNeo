/**
 * @file Plone-Lite Scoped RBAC & SQLite Session Service.
 * Manages Users, Groups, Roles, path-scoped `role_grants` (with URL prefix inheritance),
 * Argon2id passwords (`Bun.password`), and HTTP-only SQLite sessions.
 */

import type { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { getDatabase } from '@/database/sqlite'

/**
 * SQLite user account record.
 */
export interface UserRecord {
  id: number
  username: string
  email: string
  display_name: string
  is_active: number
  created_at: string
}

/**
 * SQLite RBAC group record.
 */
export interface GroupRecord {
  id: number
  name: string
  description: string
}

/**
 * SQLite Plone-Lite role record (e.g. `Reader`, `Writer`, `Editor`, `Publisher`, `Super User`).
 */
export interface RoleRecord {
  id: number
  name: string
  description: string
}

/**
 * Path-scoped role assignment granting a role to a user or group on a URL prefix.
 */
export interface RoleGrantRecord {
  id: number
  principal_type: 'user' | 'group'
  principal_id: number
  principal_name: string
  role_id: number
  role_name: string
  scope_path: string
}

const SESSION_TTL_DAYS = 14

/**
 * Normalizes a `scope_path` (always leading `/`, no trailing `/` except for `'/'`).
 *
 * @param rawPath - Raw URL path or scope path
 * @returns Normalized path string
 */
export function normalizeScopePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed === '/') {
    return '/'
  }
  const withLead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLead.replace(/\/+$/, '') || '/'
}

/**
 * Checks whether `scopePath` is a path-boundary prefix of `requestPath` (Plone acquisition).
 * Example: `'/recipes'` matches `'/recipes'` and `'/recipes/breakfast/pancakes'`,
 * but does NOT match `'/recipes2'`.
 *
 * @param scopePath - Grant scope path (e.g. `'/'`, `'/recipes'`)
 * @param requestPath - Normalized request path (after stripping `APP_PREFIX`)
 * @returns True if `scopePath` applies to `requestPath`
 */
export function scopeMatchesPath(scopePath: string, requestPath: string): boolean {
  const scope = normalizeScopePath(scopePath)
  const target = normalizeScopePath(requestPath)
  if (scope === '/') {
    return true
  }
  return target === scope || target.startsWith(`${scope}/`)
}

/**
 * Hashes a raw session token using SHA-256 before storing or querying in SQLite.
 *
 * @param rawToken - Plaintext cookie session token
 * @returns 64-char hex digest
 */
export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex')
}

/**
 * Creates a new user with an Argon2id password hash (`Bun.password.hash`).
 *
 * @param input - User details
 * @param db - Optional SQLite database
 * @returns Newly created UserRecord
 */
export async function createUser(
  input: { username: string; email: string; displayName?: string; password: string },
  db: Database = getDatabase(),
): Promise<UserRecord> {
  const username = input.username.trim().toLowerCase()
  const email = input.email.trim().toLowerCase()
  const displayName = (input.displayName || input.username).trim()
  const passwordHash = await Bun.password.hash(input.password, { algorithm: 'argon2id' })

  const row = db
    .query<UserRecord, [string, string, string, string]>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES (?, ?, ?, ?, 1)
       RETURNING id, username, email, display_name, is_active, created_at`,
    )
    .get(username, email, displayName, passwordHash)

  if (!row) {
    throw new Error(`Failed to create user "${username}"`)
  }
  return row
}

/**
 * Verifies username/email + password against active users in SQLite.
 *
 * @param identifier - Username or email
 * @param password - Plaintext password
 * @param db - Optional SQLite database
 * @returns Matching UserRecord or null
 */
export async function verifyUserCredentials(
  identifier: string,
  password: string,
  db: Database = getDatabase(),
): Promise<UserRecord | null> {
  const norm = identifier.trim().toLowerCase()
  if (!norm || !password) {
    return null
  }
  const row = db
    .query<UserRecord & { password_hash: string }, [string, string]>(
      `SELECT id, username, email, display_name, is_active, created_at, password_hash
       FROM users
       WHERE (lower(username) = ? OR lower(email) = ?) AND is_active = 1`,
    )
    .get(norm, norm)

  if (!row || !row.password_hash) {
    return null
  }

  const valid = await Bun.password.verify(password, row.password_hash)
  if (!valid) {
    return null
  }
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name,
    is_active: row.is_active,
    created_at: row.created_at,
  }
}

/**
 * Creates a new SQLite session and returns the raw cookie token.
 *
 * @param userId - Authenticated user ID
 * @param db - Optional SQLite database
 * @returns Raw hex session token for HTTP-only cookie
 */
export function createSession(userId: number, db: Database = getDatabase()): string {
  const rawToken = randomBytes(32).toString('hex')
  const tokenHash = hashSessionToken(rawToken)
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000).toISOString()

  db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt,
  )
  return rawToken
}

/**
 * Looks up an active, non-expired session by raw cookie token.
 *
 * @param rawToken - Plaintext session cookie value
 * @param db - Optional SQLite database
 * @returns Active UserRecord or null
 */
export function getUserBySessionToken(
  rawToken: string,
  db: Database = getDatabase(),
): UserRecord | null {
  if (!rawToken) {
    return null
  }
  const tokenHash = hashSessionToken(rawToken)
  const row = db
    .query<UserRecord & { expires_at: string }, [string]>(
      `SELECT u.id, u.username, u.email, u.display_name, u.is_active, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND u.is_active = 1`,
    )
    .get(tokenHash)

  if (!row) {
    return null
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.query('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash)
    return null
  }

  db.query("UPDATE sessions SET last_seen_at = datetime('now') WHERE token_hash = ?").run(tokenHash)
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name,
    is_active: row.is_active,
    created_at: row.created_at,
  }
}

/**
 * Deletes a session by its raw cookie token (logout).
 *
 * @param rawToken - Plaintext session token
 * @param db - Optional SQLite database
 */
export function deleteSession(rawToken: string, db: Database = getDatabase()): void {
  if (!rawToken) {
    return
  }
  db.query('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(rawToken))
}

/**
 * Resolves a user's groups, effective roles, and effective powers at a given `requestPath`
 * using Plone-Lite `scope_path` prefix inheritance.
 *
 * @param userId - User ID
 * @param requestPath - Normalized request path (APP_PREFIX stripped)
 * @param db - Optional SQLite database
 * @returns Effective `{ groups, roles, permissions }`
 */
export function resolveScopedAccess(
  userId: number,
  requestPath: string,
  db: Database = getDatabase(),
): { groups: string[]; roles: string[]; permissions: Set<string> } {
  const groupRows = db
    .query<{ id: number; name: string }, [number]>(
      `SELECT g.id, g.name
       FROM groups g
       JOIN user_groups ug ON ug.group_id = g.id
       WHERE ug.user_id = ?`,
    )
    .all(userId)

  const groupIds = groupRows.map((g) => g.id)
  const groups = groupRows.map((g) => g.name)

  // Fetch direct user grants + any group grants
  const userGrants = db
    .query<{ role_id: number; role_name: string; scope_path: string }, [number]>(
      `SELECT rg.role_id, r.name AS role_name, rg.scope_path
       FROM role_grants rg
       JOIN roles r ON r.id = rg.role_id
       WHERE rg.principal_type = 'user' AND rg.principal_id = ?`,
    )
    .all(userId)

  const groupGrants: Array<{ role_id: number; role_name: string; scope_path: string }> = []
  for (const gid of groupIds) {
    const rows = db
      .query<{ role_id: number; role_name: string; scope_path: string }, [number]>(
        `SELECT rg.role_id, r.name AS role_name, rg.scope_path
         FROM role_grants rg
         JOIN roles r ON r.id = rg.role_id
         WHERE rg.principal_type = 'group' AND rg.principal_id = ?`,
      )
      .all(gid)
    groupGrants.push(...rows)
  }

  const matchedRoleIds = new Set<number>()
  const roleNames = new Set<string>()

  for (const grant of [...userGrants, ...groupGrants]) {
    if (scopeMatchesPath(grant.scope_path, requestPath)) {
      matchedRoleIds.add(grant.role_id)
      roleNames.add(grant.role_name)
    }
  }

  const permissions = new Set<string>()
  for (const roleId of matchedRoleIds) {
    const permRows = db
      .query<{ key: string }, [number]>(
        `SELECT p.key
         FROM permissions p
         JOIN role_permissions rp ON rp.permission_id = p.id
         WHERE rp.role_id = ?`,
      )
      .all(roleId)
    for (const p of permRows) {
      permissions.add(p.key)
    }
  }

  return {
    groups,
    roles: Array.from(roleNames),
    permissions,
  }
}

/**
 * Grants a role to a user or group on a `scope_path` (idempotent).
 *
 * @param principalType - `'user'` or `'group'`
 * @param principalId - Target user or group ID
 * @param roleName - Role name to grant
 * @param scopePath - URL prefix scope (defaults to `'/'`)
 * @param db - Optional SQLite Database instance
 */
export function grantRole(
  principalType: 'user' | 'group',
  principalId: number,
  roleName: string,
  scopePath: string = '/',
  db: Database = getDatabase(),
): void {
  const role = db
    .query<{ id: number }, [string]>('SELECT id FROM roles WHERE lower(name) = lower(?)')
    .get(roleName.trim())
  if (!role) {
    throw new Error(`Role "${roleName}" does not exist`)
  }
  db.query(
    `INSERT OR IGNORE INTO role_grants (principal_type, principal_id, role_id, scope_path)
     VALUES (?, ?, ?, ?)`,
  ).run(principalType, principalId, role.id, normalizeScopePath(scopePath))
}

/**
 * Revokes a role grant by ID.
 *
 * @param grantId - Role grant primary key ID
 * @param db - Optional SQLite Database instance
 */
export function revokeRoleGrant(grantId: number, db: Database = getDatabase()): void {
  db.query('DELETE FROM role_grants WHERE id = ?').run(grantId)
}

/**
 * Creates a group (idempotent) and returns it.
 *
 * @param name - Unique group name
 * @param description - Optional human-readable group description
 * @param db - Optional SQLite Database instance
 * @returns Created or existing GroupRecord
 */
export function createGroup(
  name: string,
  description: string = '',
  db: Database = getDatabase(),
): GroupRecord {
  const trimmed = name.trim()
  db.query('INSERT OR IGNORE INTO groups (name, description) VALUES (?, ?)').run(trimmed, description)
  const row = db
    .query<GroupRecord, [string]>('SELECT id, name, description FROM groups WHERE name = ?')
    .get(trimmed)
  if (!row) {
    throw new Error(`Failed to create group "${trimmed}"`)
  }
  return row
}

/**
 * Adds a user to a group (idempotent).
 *
 * @param userId - User ID
 * @param groupId - Group ID
 * @param db - Optional SQLite Database instance
 */
export function addUserToGroup(
  userId: number,
  groupId: number,
  db: Database = getDatabase(),
): void {
  db.query('INSERT OR IGNORE INTO user_groups (user_id, group_id) VALUES (?, ?)').run(userId, groupId)
}

/**
 * Lists all users, groups, roles, and scoped grants for the Admin RBAC UI.
 *
 * @param db - Optional SQLite Database instance
 * @returns Overview object with users, groups, roles, and resolved grants
 */
export function listRbacOverview(db: Database = getDatabase()): {
  users: UserRecord[]
  groups: GroupRecord[]
  roles: RoleRecord[]
  grants: RoleGrantRecord[]
} {
  const users = db
    .query<UserRecord, []>(
      'SELECT id, username, email, display_name, is_active, created_at FROM users ORDER BY username',
    )
    .all()
  const groups = db
    .query<GroupRecord, []>('SELECT id, name, description FROM groups ORDER BY name')
    .all()
  const roles = db
    .query<RoleRecord, []>('SELECT id, name, description FROM roles ORDER BY id')
    .all()

  const rawGrants = db
    .query<
      {
        id: number
        principal_type: 'user' | 'group'
        principal_id: number
        role_id: number
        role_name: string
        scope_path: string
      },
      []
    >(
      `SELECT rg.id, rg.principal_type, rg.principal_id, rg.role_id, r.name AS role_name, rg.scope_path
       FROM role_grants rg
       JOIN roles r ON r.id = rg.role_id
       ORDER BY rg.scope_path, rg.principal_type, r.name`,
    )
    .all()

  const userMap = new Map(users.map((u) => [u.id, u.username]))
  const groupMap = new Map(groups.map((g) => [g.id, g.name]))

  const grants: RoleGrantRecord[] = rawGrants.map((g) => ({
    ...g,
    principal_name:
      g.principal_type === 'user'
        ? userMap.get(g.principal_id) || `user#${g.principal_id}`
        : groupMap.get(g.principal_id) || `group#${g.principal_id}`,
  }))

  return { users, groups, roles, grants }
}
