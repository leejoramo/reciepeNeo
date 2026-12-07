/**
 * @file Built-in Standard OAuth2 / OIDC Authorization Code + PKCE client.
 * Compatible with Google, Apple, Clerk Hosted OIDC, Authentik, or any standard OIDC IdP.
 * Enforces strict pre-provisioned allow-listing against SQLite `users` + `oidc_identities`
 * (zero third-party browser JS, zero auto-signup, zero auto-role).
 */

import type { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import type { UserRecord } from '@/auth/rbacService'
import { getDatabase } from '@/database/sqlite'

/** Subset of OIDC discovery document endpoints required for Authorization Code + PKCE. */
export interface OidcDiscoveryDocument {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  userinfo_endpoint?: string
}

/** Verified identity claims returned from the OIDC provider. */
export interface OidcIdentityClaims {
  issuer: string
  subject: string
  email: string
  name?: string
}

const discoveryCache = new Map<string, OidcDiscoveryDocument>()

/**
 * Clears the cached OIDC discovery documents (primarily for unit tests).
 */
export function clearOidcDiscoveryCache(): void {
  discoveryCache.clear()
}

/**
 * Generates a fresh PKCE `(codeVerifier, codeChallenge)` pair (S256) and CSRF `state` token.
 *
 * @returns `{ state, codeVerifier, codeChallenge }`
 */
export function generatePkcePair(): {
  state: string
  codeVerifier: string
  codeChallenge: string
} {
  const state = randomBytes(16).toString('hex')
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  return { state, codeVerifier, codeChallenge }
}

/**
 * Fetches and caches the OIDC provider's `.well-known/openid-configuration` document.
 *
 * @param issuerUrl - Base OIDC issuer URL (no trailing slash)
 * @returns Parsed OidcDiscoveryDocument
 */
export async function fetchOidcDiscovery(issuerUrl: string): Promise<OidcDiscoveryDocument> {
  const cleanIssuer = issuerUrl.trim().replace(/\/+$/, '')
  const cached = discoveryCache.get(cleanIssuer)
  if (cached) {
    return cached
  }

  const discoveryUrl = `${cleanIssuer}/.well-known/openid-configuration`
  const res = await fetch(discoveryUrl, { headers: { Accept: 'application/json' } })
  if (!res.ok) {
    throw new Error(`OIDC discovery failed (${res.status}) for ${discoveryUrl}`)
  }

  const doc = (await res.json()) as Partial<OidcDiscoveryDocument>
  if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint) {
    throw new Error(`OIDC discovery document at ${discoveryUrl} is missing required endpoints`)
  }

  const normalized: OidcDiscoveryDocument = {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    userinfo_endpoint: doc.userinfo_endpoint,
  }
  discoveryCache.set(cleanIssuer, normalized)
  return normalized
}

/**
 * Builds the OIDC Authorization Code + PKCE redirect URL.
 *
 * @param params - Discovery document, client ID, redirect URI, scopes, state, and PKCE challenge
 * @returns Full authorization URL to redirect the browser to
 */
export function buildOidcAuthorizationUrl(params: {
  discovery: OidcDiscoveryDocument
  clientId: string
  redirectUri: string
  scopes: string
  state: string
  codeChallenge: string
}): string {
  const url = new URL(params.discovery.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('scope', params.scopes)
  url.searchParams.set('state', params.state)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

/**
 * Decodes the payload segment of a JWT `id_token` (used after direct HTTPS token exchange with the IdP).
 *
 * @param jwt - Raw JWT string
 * @returns Parsed claims record or null
 */
function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split('.')
  if (parts.length < 2) {
    return null
  }
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf-8')
    return JSON.parse(json) as Record<string, unknown>
  } catch {
    return null
  }
}

/**
 * Exchanges an OIDC authorization code + PKCE verifier at `token_endpoint` and resolves
 * `{ issuer, subject, email, name }` from `userinfo_endpoint` (or `id_token`).
 *
 * @param params - OIDC exchange parameters
 * @returns Verified OidcIdentityClaims
 */
export async function exchangeOidcCode(params: {
  discovery: OidcDiscoveryDocument
  code: string
  codeVerifier: string
  clientId: string
  clientSecret?: string
  redirectUri: string
}): Promise<OidcIdentityClaims> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    code_verifier: params.codeVerifier,
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
  })
  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret)
  }

  const tokenRes = await fetch(params.discovery.token_endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body,
  })
  if (!tokenRes.ok) {
    throw new Error(`OIDC token exchange failed (${tokenRes.status})`)
  }

  const tokens = (await tokenRes.json()) as {
    access_token?: string
    id_token?: string
  }

  let claims: Record<string, unknown> = {}
  if (tokens.id_token) {
    claims = decodeJwtPayload(tokens.id_token) || {}
  }

  if (params.discovery.userinfo_endpoint && tokens.access_token) {
    const uiRes = await fetch(params.discovery.userinfo_endpoint, {
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        Accept: 'application/json',
      },
    })
    if (uiRes.ok) {
      const userInfo = (await uiRes.json()) as Record<string, unknown>
      claims = { ...claims, ...userInfo }
    }
  }

  const subject = typeof claims.sub === 'string' ? claims.sub.trim() : ''
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
  const name = typeof claims.name === 'string' ? claims.name.trim() : undefined

  if (!subject) {
    throw new Error('OIDC provider response did not contain a valid "sub" claim')
  }

  return {
    issuer: params.discovery.issuer,
    subject,
    email,
    name,
  }
}

/**
 * Resolves an OIDC identity strictly against **pre-provisioned, active** SQLite `users`.
 * - First checks immutable `oidc_identities (issuer, subject)`.
 * - If not yet bound, matches an active pre-provisioned user by lowercase `email` and binds `(issuer, subject)`.
 * - NEVER auto-creates unknown accounts or auto-grants roles.
 *
 * @param identity - Verified OIDC identity claims
 * @param db - Optional SQLite database instance
 * @returns Authorized active UserRecord or null
 */
export function resolvePreProvisionedOidcUser(
  identity: OidcIdentityClaims,
  db: Database = getDatabase(),
): UserRecord | null {
  // 1. Existing immutable (issuer, subject) binding
  const existing = db
    .query<UserRecord, [string, string]>(
      `SELECT u.id, u.username, u.email, u.display_name, u.is_active, u.allow_local_password, u.created_at
       FROM oidc_identities oi
       JOIN users u ON u.id = oi.user_id
       WHERE oi.issuer = ? AND oi.subject = ? AND u.is_active = 1`,
    )
    .get(identity.issuer, identity.subject)

  if (existing) {
    return existing
  }

  // 2. First-time login for a pre-provisioned active employee matched by email
  if (!identity.email) {
    return null
  }
  const byEmail = db
    .query<UserRecord, [string]>(
      `SELECT id, username, email, display_name, is_active, allow_local_password, created_at
       FROM users
       WHERE lower(email) = lower(?) AND is_active = 1`,
    )
    .get(identity.email)

  if (!byEmail) {
    return null
  }

  db.query(
    `INSERT OR IGNORE INTO oidc_identities (user_id, issuer, subject, email)
     VALUES (?, ?, ?, ?)`,
  ).run(byEmail.id, identity.issuer, identity.subject, identity.email)

  return byEmail
}
