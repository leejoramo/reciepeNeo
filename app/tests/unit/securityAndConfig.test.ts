import { afterEach, describe, expect, it } from 'bun:test'
import { buildAppUrl, getConfig, normalizePrefix } from '@/config'
import { sanitizeHtml } from '@/content/markdown'
import { isPublicPath, registerAuthProvider, resolveRequestUser, userHasPermission } from '@/guards/auth'
import { generateCsrfToken, safeCompare } from '@/guards/csrf'
import { sanitizeNextUrl } from '@/routes/web/auth'
import { isSafeImageFilename, resolveSafeContentPath, slugify } from '@/utils/pathSafety'

describe('Config, Path Safety, CSRF & Auth Stubs', () => {
  afterEach(() => {
    process.env.AUTH_ENABLED = 'false'
    registerAuthProvider(null)
  })

  it('normalizes optional APP_PREFIX and builds URLs cleanly', () => {
    expect(normalizePrefix('')).toBe('')
    expect(normalizePrefix('/')).toBe('')
    expect(normalizePrefix('recipeNeo/')).toBe('/recipeNeo')
    expect(buildAppUrl('/recipes', '/recipeNeo')).toBe('/recipeNeo/recipes')
    expect(buildAppUrl('/', '/recipeNeo')).toBe('/recipeNeo/')
    expect(buildAppUrl('/recipes', '')).toBe('/recipes')
    // Idempotency: already-prefixed paths must never be double-prefixed
    expect(buildAppUrl('/recipeNeo/recipes', '/recipeNeo')).toBe('/recipeNeo/recipes')
    expect(buildAppUrl('/recipeNeo/', '/recipeNeo')).toBe('/recipeNeo/')
    expect(buildAppUrl('/recipeNeo', '/recipeNeo')).toBe('/recipeNeo')
    expect(buildAppUrl('/recipeNeo?tab=1', '/recipeNeo')).toBe('/recipeNeo?tab=1')
    expect(buildAppUrl(buildAppUrl('/recipes', '/recipeNeo'), '/recipeNeo')).toBe(
      '/recipeNeo/recipes',
    )
    // Boundary check: prefix sharing a string prefix without a path boundary still prefixes
    expect(buildAppUrl('/recipeNeo-docs', '/recipeNeo')).toBe('/recipeNeo/recipeNeo-docs')
  })

  it('blocks path traversal attempts and validates image filenames', () => {
    expect(() => resolveSafeContentPath('/tmp/recipes', '../etc/passwd')).toThrow()
    expect(resolveSafeContentPath('/tmp/recipes', 'dessert', 'cake.md')).toBe(
      '/tmp/recipes/dessert/cake.md',
    )
    expect(slugify("Mom's Café & Soup!")).toBe('moms-cafe-and-soup')
    expect(isSafeImageFilename('photo.jpg')).toBe(true)
    expect(isSafeImageFilename('photo.webp')).toBe(true)
    expect(isSafeImageFilename('../evil.jpg')).toBe(false)
    expect(isSafeImageFilename('script.svg')).toBe(false)
    expect(isSafeImageFilename('anim.gif')).toBe(false)
  })

  it('defaults AUTH_ENABLED=true and refuses production startup with AUTH_ENABLED=false', () => {
    expect(getConfig({}).authEnabled).toBe(true)
    expect(() =>
      getConfig({
        APP_ENV: 'production',
        SESSION_SECRET: 'a-strong-production-secret-value-1234',
        AUTH_ENABLED: 'false',
      }),
    ).toThrow('AUTH_ENABLED must be true in production.')
  })

  it('evaluates explicit public allow-list paths and blocks open redirects', () => {
    expect(isPublicPath('/login')).toBe(true)
    expect(isPublicPath('/login/local')).toBe(true)
    expect(isPublicPath('/heartbeat')).toBe(true)
    expect(isPublicPath('/static/css/recipeserver.css')).toBe(true)
    expect(isPublicPath('/auth/oidc/callback')).toBe(true)
    expect(isPublicPath('/')).toBe(false)
    expect(isPublicPath('/recipes')).toBe(false)
    expect(isPublicPath('/api/recipes')).toBe(false)

    const fallback = buildAppUrl('/')
    expect(sanitizeNextUrl('/recipes/dessert/cake')).toBe('/recipes/dessert/cake')
    expect(sanitizeNextUrl('//evil.com')).toBe(fallback)
    expect(sanitizeNextUrl('/\\evil.com')).toBe(fallback)
    expect(sanitizeNextUrl('https://evil.com')).toBe(fallback)
    expect(sanitizeNextUrl('/ok\r\nSet-Cookie: bad=1')).toBe(fallback)
  })

  it('sanitizes XSS vectors with Bun native HTMLRewriter while preserving safe Markdown & scaling spans', () => {
    const dirty =
      '<p>Hello <span class="scaled-measurement is-scaled" data-base-amount="600">1200g</span> ' +
      '<em data-scalable="true">2 cups</em></p>' +
      '<img src="ok.jpg" alt="Pie" onerror="alert(1)">' +
      '<img/onerror=alert(2) src="x.png">' +
      '<a href="&#x6a;avascript:alert(3)">bad</a>' +
      '<a href="https://example.com/recipe">good</a>' +
      '<script>alert(4)</script>' +
      '<svg onload="alert(5)"><animate></animate></svg>' +
      '<form action="https://evil.com"><input name="pw"></form>'

    const clean = sanitizeHtml(dirty)
    expect(clean).toContain('class="scaled-measurement is-scaled"')
    expect(clean).toContain('data-base-amount="600"')
    expect(clean).toContain('data-scalable="true"')
    expect(clean).toContain('href="https://example.com/recipe"')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('<svg')
    expect(clean).not.toContain('<form')
    expect(clean).not.toContain('<input')
    expect(clean).toContain('href="#"')
  })

  it('derives deterministic HMAC CSRF tokens and compares safely', () => {
    const t1 = generateCsrfToken('seed-123')
    const t2 = generateCsrfToken('seed-123')
    const t3 = generateCsrfToken('seed-456')
    expect(t1.length).toBe(64)
    expect(safeCompare(t1, t2)).toBe(true)
    expect(safeCompare(t1, t3)).toBe(false)
  })

  it('passes through in Phase 1 (AUTH_ENABLED=false) and enforces when AUTH_ENABLED=true', async () => {
    const req = new Request('http://localhost:5003/recipes')
    process.env.AUTH_ENABLED = 'false'
    const devUser = await resolveRequestUser(req)
    expect(devUser).not.toBeNull()
    expect(userHasPermission(devUser, 'content:edit')).toBe(true)

    process.env.AUTH_ENABLED = 'true'
    const anonUser = await resolveRequestUser(req)
    expect(anonUser).toBeNull()
    expect(userHasPermission(anonUser, 'content:read')).toBe(false)
  })
})
