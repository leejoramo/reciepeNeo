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
  allow_local_password?: number
  avatar_version?: number
  last_login_at?: string | null
  created_at: string
}

/**
 * SQLite hashed user-bound API token metadata (never includes plaintext secret).
 */
export interface ApiTokenRecord {
  id: number
  user_id: number
  username: string
  name: string
  expires_at: string | null
  last_used_at: string | null
  created_at: string
}

/**
 * Resolved group membership pairing user and group identifiers for the Admin UI.
 */
export interface GroupMembershipRecord {
  user_id: number
  username: string
  group_id: number
  group_name: string
}

/** Pre-loaded effective role grant (direct or group-inherited) with its permission keys. */
export interface EffectiveUserGrant {
  roleName: string
  scopePath: string
  permissions: string[]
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
 * Creates a new user. When `password` is provided and `allowLocalPassword` is not explicitly false,
 * hashes the password with Argon2id and marks the account eligible for break-glass local login.
 * When `password` is omitted/empty, creates a passwordless OIDC-only employee account.
 *
 * @param input - User details
 * @param db - Optional SQLite database
 * @returns Newly created UserRecord
 */
export async function createUser(
  input: {
    username: string
    email: string
    displayName?: string
    password?: string
    allowLocalPassword?: boolean
  },
  db: Database = getDatabase(),
): Promise<UserRecord> {
  const username = input.username.trim().toLowerCase()
  const email = input.email.trim().toLowerCase()
  const displayName = (input.displayName || input.username).trim()
  const hasPassword = Boolean(input.password && input.password.length > 0)
  const allowLocal = input.allowLocalPassword !== undefined ? Boolean(input.allowLocalPassword && hasPassword) : hasPassword
  const passwordHash = allowLocal
    ? await Bun.password.hash(input.password!, { algorithm: 'argon2id' })
    : ''

  const row = db
    .query<UserRecord, [string, string, string, string, number]>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active, allow_local_password)
       VALUES (?, ?, ?, ?, 1, ?)
       RETURNING id, username, email, display_name, is_active, allow_local_password, created_at`,
    )
    .get(username, email, displayName, passwordHash, allowLocal ? 1 : 0)

  if (!row) {
    throw new Error(`Failed to create user "${username}"`)
  }
  return row
}

/**
 * Verifies username/email + password against active users explicitly permitted for local login.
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
      `SELECT id, username, email, display_name, is_active, allow_local_password, created_at, password_hash
       FROM users
       WHERE (lower(username) = ? OR lower(email) = ?)
         AND is_active = 1
         AND allow_local_password = 1`,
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
    allow_local_password: row.allow_local_password,
    created_at: row.created_at,
  }
}

/**
 * Looks up a user account by numeric primary key ID (excluding avatar BLOB bytes).
 *
 * @param userId - User ID
 * @param db - Optional SQLite database
 * @returns UserRecord or null
 */
export function getUserById(userId: number, db: Database = getDatabase()): UserRecord | null {
  if (!Number.isInteger(userId) || userId <= 0) {
    return null
  }
  return (
    db
      .query<UserRecord, [number]>(
        `SELECT id, username, email, display_name, is_active, allow_local_password, avatar_version, created_at
         FROM users
         WHERE id = ?`,
      )
      .get(userId) ?? null
  )
}

/** Input payload for updating a user's profile (Full Name, Email, optional Password, Avatar). */
export interface UpdateUserProfileInput {
  displayName?: string
  email?: string
  password?: string
  avatarBlob?: Uint8Array | null
  removeAvatar?: boolean
}

/**
 * Updates a user's Full Name (`display_name`), optional email, optional Argon2id password,
 * and optional JPEG avatar BLOB (incrementing `avatar_version` for cache busting).
 *
 * @param userId - Target user ID
 * @param input - Fields to update
 * @param db - Optional SQLite database
 * @returns Updated UserRecord or null if user does not exist
 */
export async function updateUserProfile(
  userId: number,
  input: UpdateUserProfileInput,
  db: Database = getDatabase(),
): Promise<UserRecord | null> {
  const existing = getUserById(userId, db)
  if (!existing) {
    return null
  }

  const nextDisplayName =
    input.displayName !== undefined ? input.displayName.trim() || existing.username : existing.display_name
  const nextEmail = input.email !== undefined ? input.email.trim().toLowerCase() : existing.email
  if (!nextEmail) {
    throw new Error('Email cannot be empty.')
  }

  db.query(
    "UPDATE users SET display_name = ?, email = ?, updated_at = datetime('now') WHERE id = ?",
  ).run(nextDisplayName, nextEmail, userId)

  if (input.password !== undefined && input.password.length > 0) {
    if (input.password.length < 8) {
      throw new Error('Password must be at least 8 characters.')
    }
    const passwordHash = await Bun.password.hash(input.password, { algorithm: 'argon2id' })
    db.query(
      "UPDATE users SET password_hash = ?, allow_local_password = 1, updated_at = datetime('now') WHERE id = ?",
    ).run(passwordHash, userId)
  }

  if (input.removeAvatar) {
    db.query(
      "UPDATE users SET avatar_blob = NULL, avatar_version = 0, updated_at = datetime('now') WHERE id = ?",
    ).run(userId)
  } else if (input.avatarBlob && input.avatarBlob.byteLength > 0) {
    db.query(
      "UPDATE users SET avatar_blob = ?, avatar_mime = 'image/jpeg', avatar_version = COALESCE(avatar_version, 0) + 1, updated_at = datetime('now') WHERE id = ?",
    ).run(input.avatarBlob, userId)
  }

  return getUserById(userId, db)
}

/**
 * Activates or deactivates a user account. Deactivating immediately deletes all active sessions.
 *
 * @param userId - Target user ID
 * @param active - True to activate, false to deactivate (offboard)
 * @param db - Optional SQLite database
 */
export function setUserActive(
  userId: number,
  active: boolean,
  db: Database = getDatabase(),
): void {
  db.query("UPDATE users SET is_active = ?, updated_at = datetime('now') WHERE id = ?").run(
    active ? 1 : 0,
    userId,
  )
  if (!active) {
    db.query('DELETE FROM sessions WHERE user_id = ?').run(userId)
  }
}

/**
 * Updates an existing user's Argon2id password hash and enables `allow_local_password = 1`
 * (used for break-glass admin password resets via CLI).
 *
 * @param identifier - Existing username or email
 * @param newPassword - New plaintext password
 * @param db - Optional SQLite database
 * @returns Updated UserRecord or null if not found
 */
export async function resetUserPassword(
  identifier: string,
  newPassword: string,
  db: Database = getDatabase(),
): Promise<UserRecord | null> {
  const norm = identifier.trim().toLowerCase()
  const existing = db
    .query<UserRecord, [string, string]>(
      `SELECT id, username, email, display_name, is_active, allow_local_password, created_at
       FROM users
       WHERE lower(username) = ? OR lower(email) = ?`,
    )
    .get(norm, norm)
  if (!existing) {
    return null
  }
  const passwordHash = await Bun.password.hash(newPassword, { algorithm: 'argon2id' })
  db.query(
    `UPDATE users
     SET password_hash = ?, allow_local_password = 1, is_active = 1, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(passwordHash, existing.id)
  return { ...existing, is_active: 1, allow_local_password: 1 }
}

/**
 * Creates a hashed, user-bound API token and returns its one-time plaintext value (`rs_tok_<hex>`).
 *
 * @param userId - Owning user ID whose grants this token inherits
 * @param name - Descriptive token label (e.g. "CI Sync")
 * @param expiresAt - Optional ISO 8601 expiration timestamp
 * @param db - Optional SQLite database
 * @returns Created token ID and one-time plaintext secret
 */
export function createApiToken(
  userId: number,
  name: string,
  expiresAt?: string | null,
  db: Database = getDatabase(),
): { id: number; token: string } {
  const token = `rs_tok_${randomBytes(32).toString('hex')}`
  const tokenHash = hashSessionToken(token)
  const cleanName = name.trim() || 'API Token'
  const row = db
    .query<{ id: number }, [number, string, string, string | null]>(
      `INSERT INTO api_tokens (user_id, name, token_hash, expires_at)
       VALUES (?, ?, ?, ?)
       RETURNING id`,
    )
    .get(userId, cleanName, tokenHash, expiresAt ?? null)

  if (!row) {
    throw new Error(`Failed to create API token "${cleanName}"`)
  }
  return { id: row.id, token }
}

/**
 * Resolves an active user from a plaintext API token (`x-api-key` or `Authorization: Bearer ...`),
 * validating expiration and updating `last_used_at`.
 *
 * @param rawToken - Plaintext API token from request header
 * @param db - Optional SQLite database
 * @returns Owning active UserRecord or null
 */
export function getUserByApiToken(
  rawToken: string,
  db: Database = getDatabase(),
): UserRecord | null {
  if (!rawToken) {
    return null
  }
  const tokenHash = hashSessionToken(rawToken.trim())
  const row = db
    .query<UserRecord & { token_id: number; expires_at: string | null }, [string]>(
      `SELECT u.id, u.username, u.email, u.display_name, u.is_active, u.allow_local_password, u.created_at,
              t.id AS token_id, t.expires_at
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND u.is_active = 1`,
    )
    .get(tokenHash)

  if (!row) {
    return null
  }
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return null
  }

  db.query("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?").run(row.token_id)
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name,
    is_active: row.is_active,
    allow_local_password: row.allow_local_password,
    created_at: row.created_at,
  }
}

/**
 * Permanently revokes an API token by ID.
 *
 * @param tokenId - API token primary key ID
 * @param db - Optional SQLite database
 */
export function revokeApiToken(tokenId: number, db: Database = getDatabase()): void {
  db.query('DELETE FROM api_tokens WHERE id = ?').run(tokenId)
}

/**
 * Lists all user-bound API tokens (metadata only; hashes are never exposed).
 *
 * @param db - Optional SQLite database
 * @returns Array of ApiTokenRecord items
 */
export function listApiTokens(db: Database = getDatabase()): ApiTokenRecord[] {
  return db
    .query<ApiTokenRecord, []>(
      `SELECT t.id, t.user_id, u.username, t.name, t.expires_at, t.last_used_at, t.created_at
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       ORDER BY t.id DESC`,
    )
    .all()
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
  db.query("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(userId)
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
      `SELECT u.id, u.username, u.email, u.display_name, u.is_active, u.avatar_version, u.created_at, s.expires_at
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
    avatar_version: row.avatar_version,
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
 * Loads all direct and group-inherited role grants (with permission keys) for a user
 * in a single pass so content-scoped authorization can be evaluated in memory without
 * per-item SQL queries.
 *
 * @param userId - User ID
 * @param db - Optional SQLite database
 * @returns `{ groups, grants }`
 */
export function getUserGrants(
  userId: number,
  db: Database = getDatabase(),
): { groups: string[]; grants: EffectiveUserGrant[] } {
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

  const rawGrants = db
    .query<{ role_id: number; role_name: string; scope_path: string }, [number]>(
      `SELECT rg.role_id, r.name AS role_name, rg.scope_path
       FROM role_grants rg
       JOIN roles r ON r.id = rg.role_id
       WHERE rg.principal_type = 'user' AND rg.principal_id = ?`,
    )
    .all(userId)

  for (const gid of groupIds) {
    const rows = db
      .query<{ role_id: number; role_name: string; scope_path: string }, [number]>(
        `SELECT rg.role_id, r.name AS role_name, rg.scope_path
         FROM role_grants rg
         JOIN roles r ON r.id = rg.role_id
         WHERE rg.principal_type = 'group' AND rg.principal_id = ?`,
      )
      .all(gid)
    rawGrants.push(...rows)
  }

  const permsByRole = new Map<number, string[]>()
  for (const g of rawGrants) {
    if (!permsByRole.has(g.role_id)) {
      const permRows = db
        .query<{ key: string }, [number]>(
          `SELECT p.key
           FROM permissions p
           JOIN role_permissions rp ON rp.permission_id = p.id
           WHERE rp.role_id = ?`,
        )
        .all(g.role_id)
      permsByRole.set(
        g.role_id,
        permRows.map((p) => p.key),
      )
    }
  }

  const grants: EffectiveUserGrant[] = rawGrants.map((g) => ({
    roleName: g.role_name,
    scopePath: normalizeScopePath(g.scope_path),
    permissions: permsByRole.get(g.role_id) ?? [],
  }))

  return { groups, grants }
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
  const { groups, grants } = getUserGrants(userId, db)
  const roleNames = new Set<string>()
  const permissions = new Set<string>()

  for (const grant of grants) {
    if (scopeMatchesPath(grant.scopePath, requestPath)) {
      roleNames.add(grant.roleName)
      for (const perm of grant.permissions) {
        permissions.add(perm)
      }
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
 * Removes a user from a group.
 *
 * @param userId - User ID
 * @param groupId - Group ID
 * @param db - Optional SQLite Database instance
 */
export function removeUserFromGroup(
  userId: number,
  groupId: number,
  db: Database = getDatabase(),
): void {
  db.query('DELETE FROM user_groups WHERE user_id = ? AND group_id = ?').run(userId, groupId)
}

/**
 * Lists all users, groups, memberships, roles, scoped grants, and API tokens for the Admin RBAC UI.
 *
 * @param db - Optional SQLite Database instance
 * @returns Overview object with users, groups, memberships, roles, grants, and tokens
 */
export function listRbacOverview(db: Database = getDatabase()): {
  users: UserRecord[]
  groups: GroupRecord[]
  memberships: GroupMembershipRecord[]
  roles: RoleRecord[]
  grants: RoleGrantRecord[]
  tokens: ApiTokenRecord[]
} {
  const users = db
    .query<UserRecord, []>(
      'SELECT id, username, email, display_name, is_active, allow_local_password, avatar_version, created_at FROM users ORDER BY username',
    )
    .all()
  const groups = db
    .query<GroupRecord, []>('SELECT id, name, description FROM groups ORDER BY name')
    .all()
  const memberships = db
    .query<GroupMembershipRecord, []>(
      `SELECT ug.user_id, u.username, ug.group_id, g.name AS group_name
       FROM user_groups ug
       JOIN users u ON u.id = ug.user_id
       JOIN groups g ON g.id = ug.group_id
       ORDER BY g.name, u.username`,
    )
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

  const tokens = listApiTokens(db)

  return { users, groups, memberships, roles, grants, tokens }
}

/**
 * Explicit privilege rank ladder used to enforce non-escalation invariants.
 * Higher numbers represent greater privilege; non-root admins may only manage
 * roles, users, and groups strictly below their own rank.
 */
export const ROLE_RANKS: Readonly<Record<string, number>> = {
  Reader: 10,
  Writer: 20,
  Editor: 30,
  Publisher: 40,
  'CMS Manager': 60,
  'Super User': 100,
}

/**
 * Returns the numeric privilege rank for a role name (unknown roles default to `0`).
 *
 * @param roleName - Role display name (e.g. `'Publisher'`, `'CMS Manager'`, `'Super User'`)
 * @returns Numeric privilege rank
 */
export function getRoleRank(roleName: string): number {
  return ROLE_RANKS[roleName] ?? 0
}

/**
 * Returns the highest role rank held by a user across all direct and group-inherited grants.
 *
 * @param userId - Target user ID
 * @param db - Optional SQLite database
 * @returns Highest role rank (`0` if user holds no grants)
 */
export function getUserMaxRoleRank(userId: number, db: Database = getDatabase()): number {
  const { grants } = getUserGrants(userId, db)
  let maxRank = 0
  for (const grant of grants) {
    const rank = getRoleRank(grant.roleName)
    if (rank > maxRank) {
      maxRank = rank
    }
  }
  return maxRank
}

/**
 * Returns the highest role rank directly granted to a group on any scope.
 *
 * @param groupId - Target group ID
 * @param db - Optional SQLite database
 * @returns Highest role rank (`0` if group holds no grants)
 */
export function getGroupMaxRoleRank(groupId: number, db: Database = getDatabase()): number {
  const rows = db
    .query<{ role_name: string }, [number]>(
      `SELECT r.name AS role_name
       FROM role_grants rg
       JOIN roles r ON r.id = rg.role_id
       WHERE rg.principal_type = 'group' AND rg.principal_id = ?`,
    )
    .all(groupId)
  let maxRank = 0
  for (const row of rows) {
    const rank = getRoleRank(row.role_name)
    if (rank > maxRank) {
      maxRank = rank
    }
  }
  return maxRank
}

/**
 * Fetches a single `role_grants` record by ID (with resolved role name), or `null` if not found.
 *
 * @param grantId - Grant ID
 * @param db - Optional SQLite database
 * @returns Matching grant metadata or `null`
 */
export function getRoleGrantById(
  grantId: number,
  db: Database = getDatabase(),
): {
  id: number
  principal_type: 'user' | 'group'
  principal_id: number
  role_id: number
  role_name: string
  scope_path: string
} | null {
  return (
    db
      .query<
        {
          id: number
          principal_type: 'user' | 'group'
          principal_id: number
          role_id: number
          role_name: string
          scope_path: string
        },
        [number]
      >(
        `SELECT rg.id, rg.principal_type, rg.principal_id, rg.role_id, r.name AS role_name, rg.scope_path
         FROM role_grants rg
         JOIN roles r ON r.id = rg.role_id
         WHERE rg.id = ?`,
      )
      .get(grantId) ?? null
  )
}

/**
 * Checks whether an actor holds a Root `Super User` grant on `'/'`.
 *
 * @param grants - Actor's pre-loaded effective grants
 * @returns True if the actor is a Root Super User
 */
export function isRootSuperUserGrants(grants?: EffectiveUserGrant[]): boolean {
  if (!grants) {
    return false
  }
  return grants.some(
    (g) => g.roleName === 'Super User' && normalizeScopePath(g.scopePath) === '/',
  )
}

/**
 * Computes an actor's highest role rank applicable to `targetScope` (via prefix inheritance).
 *
 * @param grants - Actor's pre-loaded effective grants
 * @param targetScope - Logical scope path (e.g. `'/'`, `'/recipes'`)
 * @returns Highest applicable role rank on `targetScope`
 */
export function getActorRankForScope(
  grants: EffectiveUserGrant[] | undefined,
  targetScope: string,
): number {
  if (!grants) {
    return 0
  }
  let maxRank = 0
  for (const grant of grants) {
    if (scopeMatchesPath(grant.scopePath, targetScope)) {
      const rank = getRoleRank(grant.roleName)
      if (rank > maxRank) {
        maxRank = rank
      }
    }
  }
  return maxRank
}

/**
 * Non-escalation check: verifies whether an actor may grant or revoke `targetRoleName`
 * on `targetScope`.
 * - Root `Super User` on `'/'` may manage any role on any scope.
 * - Non-root admins (e.g. `CMS Manager`) may only manage roles with rank strictly less
 *   than their own rank on `targetScope`.
 *
 * @param actor - Actor context (`roles`, `grants`)
 * @param targetRoleName - Role name being granted or revoked
 * @param targetScope - Scope path of the grant
 * @returns True if the actor is allowed to manage this role on `targetScope`
 */
export function canActorManageRole(
  actor: { roles: string[]; grants?: EffectiveUserGrant[] } | null | undefined,
  targetRoleName: string,
  targetScope: string,
): boolean {
  if (!actor) {
    return false
  }
  if (isRootSuperUserGrants(actor.grants) || (!actor.grants && actor.roles.includes('Super User'))) {
    return true
  }
  const targetRank = getRoleRank(targetRoleName)
  if (targetRank <= 0) {
    return false
  }
  const actorRank = getActorRankForScope(actor.grants, targetScope)
  return actorRank > targetRank
}

/**
 * Protected-principal check: verifies whether an actor may edit, reset password,
 * or deactivate `targetUserId`.
 * - Root `Super User` may manage any user.
 * - Non-root admins may only manage users whose highest role rank is strictly lower
 *   than the actor's own highest role rank.
 *
 * @param actor - Actor context (`roles`, `grants`)
 * @param targetUserId - Target user ID
 * @param db - Optional SQLite database
 * @returns True if the actor is allowed to manage the target user
 */
export function canActorManageUser(
  actor: { roles: string[]; grants?: EffectiveUserGrant[] } | null | undefined,
  targetUserId: number,
  db: Database = getDatabase(),
): boolean {
  if (!actor) {
    return false
  }
  if (isRootSuperUserGrants(actor.grants) || (!actor.grants && actor.roles.includes('Super User'))) {
    return true
  }
  const actorMax = (actor.grants ?? []).reduce(
    (max, g) => Math.max(max, getRoleRank(g.roleName)),
    0,
  )
  const targetMax = getUserMaxRoleRank(targetUserId, db)
  return actorMax > targetMax
}

/**
 * Protected-group check: verifies whether an actor may add/remove members or assign grants
 * to `targetGroupId`.
 * - Root `Super User` may manage any group.
 * - Non-root admins may only manage groups whose highest role rank is strictly lower
 *   than the actor's own highest role rank (blocking escalation via `Administrators`).
 *
 * @param actor - Actor context (`roles`, `grants`)
 * @param targetGroupId - Target group ID
 * @param db - Optional SQLite database
 * @returns True if the actor is allowed to manage the target group
 */
export function canActorManageGroup(
  actor: { roles: string[]; grants?: EffectiveUserGrant[] } | null | undefined,
  targetGroupId: number,
  db: Database = getDatabase(),
): boolean {
  if (!actor) {
    return false
  }
  if (isRootSuperUserGrants(actor.grants) || (!actor.grants && actor.roles.includes('Super User'))) {
    return true
  }
  const actorMax = (actor.grants ?? []).reduce(
    (max, g) => Math.max(max, getRoleRank(g.roleName)),
    0,
  )
  const groupMax = getGroupMaxRoleRank(targetGroupId, db)
  return actorMax > groupMax
}

/**
 * Returns the set of active user IDs who hold `Super User` on `'/'` (directly or via group).
 *
 * @param db - Optional SQLite database
 * @returns Array of active Root Super User IDs
 */
export function listActiveRootSuperUserIds(db: Database = getDatabase()): number[] {
  const rows = db
    .query<{ id: number }, []>(
      `SELECT DISTINCT u.id
       FROM users u
       WHERE u.is_active = 1
         AND (
           EXISTS (
             SELECT 1 FROM role_grants rg
             JOIN roles r ON r.id = rg.role_id
             WHERE rg.principal_type = 'user'
               AND rg.principal_id = u.id
               AND r.name = 'Super User'
               AND rg.scope_path = '/'
           )
           OR EXISTS (
             SELECT 1 FROM user_groups ug
             JOIN role_grants rg ON rg.principal_type = 'group' AND rg.principal_id = ug.group_id
             JOIN roles r ON r.id = rg.role_id
             WHERE ug.user_id = u.id
               AND r.name = 'Super User'
               AND rg.scope_path = '/'
           )
         )`,
    )
    .all()
  return rows.map((r) => r.id)
}

/**
 * Last-Super-User lockout guard: returns `true` if applying the proposed mutation would
 * leave zero active users holding `Super User` on `'/'`.
 *
 * @param action - Proposed deactivation, grant revocation, or group removal
 * @param db - Optional SQLite database
 * @returns True if the mutation would cause a total Root Super User lockout
 */
export function wouldRemoveLastSuperUser(
  action:
    | { type: 'deactivate_user'; userId: number }
    | { type: 'revoke_grant'; grantId: number }
    | { type: 'remove_group_member'; groupId: number; userId: number },
  db: Database = getDatabase(),
): boolean {
  const currentRoots = listActiveRootSuperUserIds(db)
  if (currentRoots.length === 0) {
    return false
  }

  if (action.type === 'deactivate_user') {
    return currentRoots.length === 1 && currentRoots[0] === action.userId
  }

  if (action.type === 'revoke_grant') {
    const grant = getRoleGrantById(action.grantId, db)
    if (!grant || grant.role_name !== 'Super User' || normalizeScopePath(grant.scope_path) !== '/') {
      return false
    }
    const remaining = db
      .query<{ id: number }, [number, number]>(
        `SELECT DISTINCT u.id
         FROM users u
         WHERE u.is_active = 1
           AND (
             EXISTS (
               SELECT 1 FROM role_grants rg
               JOIN roles r ON r.id = rg.role_id
               WHERE rg.id != ?
                 AND rg.principal_type = 'user'
                 AND rg.principal_id = u.id
                 AND r.name = 'Super User'
                 AND rg.scope_path = '/'
             )
             OR EXISTS (
               SELECT 1 FROM user_groups ug
               JOIN role_grants rg ON rg.principal_type = 'group' AND rg.principal_id = ug.group_id
               JOIN roles r ON r.id = rg.role_id
               WHERE rg.id != ?
                 AND ug.user_id = u.id
                 AND r.name = 'Super User'
                 AND rg.scope_path = '/'
             )
           )`,
      )
      .all(action.grantId, action.grantId)
    return remaining.length === 0
  }

  // remove_group_member
  const remaining = db
    .query<{ id: number }, [number, number]>(
      `SELECT DISTINCT u.id
       FROM users u
       WHERE u.is_active = 1
         AND (
           EXISTS (
             SELECT 1 FROM role_grants rg
             JOIN roles r ON r.id = rg.role_id
             WHERE rg.principal_type = 'user'
               AND rg.principal_id = u.id
               AND r.name = 'Super User'
               AND rg.scope_path = '/'
           )
           OR EXISTS (
             SELECT 1 FROM user_groups ug
             JOIN role_grants rg ON rg.principal_type = 'group' AND rg.principal_id = ug.group_id
             JOIN roles r ON r.id = rg.role_id
             WHERE ug.user_id = u.id
               AND NOT (ug.group_id = ? AND ug.user_id = ?)
               AND r.name = 'Super User'
               AND rg.scope_path = '/'
           )
         )`,
    )
    .all(action.groupId, action.userId)
  return remaining.length === 0
}
