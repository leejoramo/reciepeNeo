import { afterEach, describe, expect, it } from 'bun:test'
import { buildAppUrl, normalizePrefix } from '@/config'
import { registerAuthProvider, resolveRequestUser, userHasPermission } from '@/guards/auth'
import { generateCsrfToken, safeCompare } from '@/guards/csrf'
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
  })

  it('blocks path traversal attempts and validates image filenames', () => {
    expect(() => resolveSafeContentPath('/tmp/recipes', '../etc/passwd')).toThrow()
    expect(resolveSafeContentPath('/tmp/recipes', 'dessert', 'cake.md')).toBe(
      '/tmp/recipes/dessert/cake.md',
    )
    expect(slugify("Mom's Café & Soup!")).toBe('moms-cafe-and-soup')
    expect(isSafeImageFilename('photo.jpg')).toBe(true)
    expect(isSafeImageFilename('../evil.jpg')).toBe(false)
    expect(isSafeImageFilename('script.svg')).toBe(false)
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
    expect(userHasPermission(devUser, 'recipes:write')).toBe(true)

    process.env.AUTH_ENABLED = 'true'
    const anonUser = await resolveRequestUser(req)
    expect(anonUser).toBeNull()
    expect(userHasPermission(anonUser, 'recipes:read')).toBe(false)
  })
})
