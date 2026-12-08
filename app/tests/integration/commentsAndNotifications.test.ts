import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUser, grantRole } from '@/auth/rbacService'
import { closeDatabase } from '@/database/sqlite'
import { generateCsrfToken } from '@/guards/csrf'
import { invalidateRecipeCache } from '@/modules/recipes/storage'
import { createApp } from '@/server'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-comments-int-'))
const prevEnv = { ...process.env }

let app: ReturnType<typeof createApp>
let adminSession = ''
let readerSession = ''

function extractSessionToken(res: Response): string {
  const cookies = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || '']
  for (const c of cookies) {
    const match = c.match(/rs_session=([^;]+)/)
    if (match && match[1]) {
      return match[1]
    }
  }
  return ''
}

async function loginAs(identifier: string, password: string): Promise<string> {
  const seed = `seed-${identifier}`
  const csrf = generateCsrfToken(seed)
  const res = await app.handle(
    new Request('http://localhost/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `guestCsrfToken=${seed}`,
      },
      body: new URLSearchParams({
        identifier,
        password,
        next: '/recipes',
        _csrf: csrf,
      }),
    }),
  )
  expect(res.status).toBe(302)
  return extractSessionToken(res)
}

beforeAll(async () => {
  // Seed two recipe bundles in temp RECIPES_DIR: one Published, one Archived
  const pubDir = path.join(tmpDir, 'dessert', 'apple-pie')
  fs.mkdirSync(pubDir, { recursive: true })
  fs.writeFileSync(
    path.join(pubDir, 'apple-pie.md'),
    [
      '---',
      'status: Published',
      'author: superadmin',
      '---',
      '# Apple Pie',
      '',
      'Classic pie.',
      '',
      '---',
      '',
      '- *4* apples',
      '',
      '---',
      '',
      'Bake until golden.',
    ].join('\n'),
    'utf-8',
  )

  const archDir = path.join(tmpDir, 'dessert', 'old-tart')
  fs.mkdirSync(archDir, { recursive: true })
  fs.writeFileSync(
    path.join(archDir, 'old-tart.md'),
    [
      '---',
      'status: Archived',
      'author: superadmin',
      '---',
      '# Old Tart',
      '',
      'Archived recipe.',
      '',
      '---',
      '',
      '- *2* pears',
      '',
      '---',
      '',
      'Bake.',
    ].join('\n'),
    'utf-8',
  )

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

  const reader = await createUser({
    username: 'sarah',
    email: 'sarah@example.com',
    displayName: 'Sarah Chef',
    password: 'ReaderPassword123!',
  })
  grantRole('user', reader.id, 'Reader', '/recipes')

  adminSession = await loginAs('superadmin', 'AdminPassword123!')
  readerSession = await loginAs('sarah', 'ReaderPassword123!')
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

describe('Integration: Comments API, Notifications Hub, and Private Atom Feed', () => {
  let createdCommentId = ''

  it('lists active mentionable users', async () => {
    const res = await app.handle(
      new Request('http://localhost/api/comments/mentionable-users', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(res.status).toBe(200)
    const data = (await res.json()) as { users: Array<{ username: string }> }
    expect(data.users.map((u) => u.username)).toContain('sarah')
    expect(data.users.map((u) => u.username)).toContain('superadmin')
  })

  it('posts a comment with @mention, writes comments.md, and triggers notification counts', async () => {
    const csrf = generateCsrfToken(adminSession)
    const res = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/apple-pie', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': csrf,
        },
        body: JSON.stringify({ body: 'Hey @sarah try **cinnamon** here!' }),
      }),
    )
    expect(res.status).toBe(201)
    const data = (await res.json()) as { comment: { id: string; bodyHtml: string } }
    createdCommentId = data.comment.id
    expect(createdCommentId).toMatch(/^c_[a-f0-9]{6}$/)
    expect(data.comment.bodyHtml).toContain('<strong>cinnamon</strong>')
    expect(data.comment.bodyHtml).toContain('data-mention="sarah"')

    // Verify comments.md was written to disk
    const commentsFile = path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md')
    expect(fs.existsSync(commentsFile)).toBe(true)

    // Sarah has 1 pending @mention acknowledgment
    const countRes = await app.handle(
      new Request('http://localhost/api/notifications/count', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(countRes.status).toBe(200)
    const counts = (await countRes.json()) as { needsAckCount: number; totalBadgeCount: number }
    expect(counts.needsAckCount).toBe(1)
    expect(counts.totalBadgeCount).toBe(1)
  })

  it('enforces edit ownership and allows author edit', async () => {
    // Sarah cannot edit superadmin's comment -> 403
    const sarahCsrf = generateCsrfToken(readerSession)
    const forbiddenRes = await app.handle(
      new Request(`http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: JSON.stringify({ body: 'Hijacked edit' }),
      }),
    )
    expect(forbiddenRes.status).toBe(403)

    // Superadmin edits own comment -> 200
    const adminCsrf = generateCsrfToken(adminSession)
    const okRes = await app.handle(
      new Request(`http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ body: 'Hey @sarah try **nutmeg** instead!' }),
      }),
    )
    expect(okRes.status).toBe(200)
    const updated = (await okRes.json()) as { comment: { editedAt?: string; bodyHtml: string } }
    expect(updated.comment.editedAt).toBeDefined()
    expect(updated.comment.bodyHtml).toContain('<strong>nutmeg</strong>')
  })

  it('toggles single-choice 4-emoji reactions in comments.md quietly without emitting notifications', async () => {
    const sarahCsrf = generateCsrfToken(readerSession)
    // Add ❤️ reaction
    const heartRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/reactions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: JSON.stringify({ emoji: '❤️' }),
        },
      ),
    )
    expect(heartRes.status).toBe(200)
    const heartData = (await heartRes.json()) as {
      reactions: Record<string, string[]>
      userReaction: string | null
    }
    expect(heartData.reactions).toEqual({ '❤️': ['sarah'] })
    expect(heartData.userReaction).toBe('❤️')

    // Switching to 🎉 replaces ❤️ (single-choice per user)
    const partyRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/reactions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: JSON.stringify({ emoji: '🎉' }),
        },
      ),
    )
    expect(partyRes.status).toBe(200)
    const partyData = (await partyRes.json()) as {
      reactions: Record<string, string[]>
      userReaction: string | null
    }
    expect(partyData.reactions).toEqual({ '🎉': ['sarah'] })
    expect(partyData.userReaction).toBe('🎉')

    const rawFile = fs.readFileSync(
      path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md'),
      'utf-8',
    )
    expect(rawFile).toContain('> reactions: 🎉 @sarah')

    // Reject unsupported emoji -> 400
    const badEmojiRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/reactions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: JSON.stringify({ emoji: '🔥' }),
        },
      ),
    )
    expect(badEmojiRes.status).toBe(400)

    // Superadmin has 0 notifications from Sarah's quiet reaction
    const adminCountsRes = await app.handle(
      new Request('http://localhost/api/notifications/count', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    const adminCounts = (await adminCountsRes.json()) as { totalBadgeCount: number }
    expect(adminCounts.totalBadgeCount).toBe(0)

    // Clicking active 🎉 again toggles it off and removes `> reactions:` line
    const offRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/reactions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: JSON.stringify({ emoji: '🎉' }),
        },
      ),
    )
    expect(offRes.status).toBe(200)
    const offData = (await offRes.json()) as {
      reactions: Record<string, string[]>
      userReaction: string | null
    }
    expect(offData.reactions).toEqual({})
    expect(offData.userReaction).toBeNull()

    const rawAfter = fs.readFileSync(
      path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md'),
      'utf-8',
    )
    expect(rawAfter).not.toContain('> reactions:')
  })

  it('toggles comment Resolve/Reopen state in comments.md quietly', async () => {
    const sarahCsrf = generateCsrfToken(readerSession)
    const resolveRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: '{}',
        },
      ),
    )
    expect(resolveRes.status).toBe(200)
    const resolvedData = (await resolveRes.json()) as {
      isResolved: boolean
      resolvedBy?: string
      resolvedAt?: string
    }
    expect(resolvedData.isResolved).toBe(true)
    expect(resolvedData.resolvedBy).toBe('sarah')
    expect(resolvedData.resolvedAt).toBeDefined()

    const rawResolved = fs.readFileSync(
      path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md'),
      'utf-8',
    )
    expect(rawResolved).toContain('> resolved: @sarah · ')

    // Reopen removes `> resolved:` line
    const reopenRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: '{}',
        },
      ),
    )
    expect(reopenRes.status).toBe(200)
    const reopenedData = (await reopenRes.json()) as { isResolved: boolean }
    expect(reopenedData.isResolved).toBe(false)

    const rawReopened = fs.readFileSync(
      path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md'),
      'utf-8',
    )
    expect(rawReopened).not.toContain('> resolved:')
  })

  it('supports 1-level replies, rejects reply-to-reply and direct reply resolve, and blocks replies on resolved parents', async () => {
    const sarahCsrf = generateCsrfToken(readerSession)
    const replyRes = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/apple-pie', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: JSON.stringify({
          body: 'Great suggestion!',
          parentId: createdCommentId,
        }),
      }),
    )
    expect(replyRes.status).toBe(201)
    const replyData = (await replyRes.json()) as { comment: { id: string; parentId?: string } }
    const replyId = replyData.comment.id
    expect(replyData.comment.parentId).toBe(createdCommentId)

    const rawWithReply = fs.readFileSync(
      path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md'),
      'utf-8',
    )
    expect(rawWithReply).toContain(`### `)
    expect(rawWithReply).toContain(`reply-to:${createdCommentId}`)

    // Replying to a reply -> 400
    const nestedRes = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/apple-pie', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: JSON.stringify({
          body: 'Too deep!',
          parentId: replyId,
        }),
      }),
    )
    expect(nestedRes.status).toBe(400)

    // Resolving a reply directly -> 400
    const resolveReplyRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${replyId}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: '{}',
        },
      ),
    )
    expect(resolveReplyRes.status).toBe(400)

    // Resolve parent -> replying to resolved parent returns 409
    await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: '{}',
        },
      ),
    )
    const replyToResolvedRes = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/apple-pie', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: JSON.stringify({
          body: 'Should be blocked while resolved',
          parentId: createdCommentId,
        }),
      }),
    )
    expect(replyToResolvedRes.status).toBe(409)

    // Reopen parent so subsequent delete test cascade-deletes parent + reply cleanly
    await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${readerSession}`,
            'x-csrf-token': sarahCsrf,
          },
          body: '{}',
        },
      ),
    )
  })

  it('renders /notifications hub, rotates private Atom feed token, serves Atom XML, and revokes cleanly', async () => {
    const pageRes = await app.handle(
      new Request('http://localhost/notifications?tab=needs_ack', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(pageRes.status).toBe(200)
    const html = await pageRes.text()
    expect(html).toContain('Notifications')
    expect(html).toContain('Apple Pie')

    // Rotate feed token
    const sarahCsrf = generateCsrfToken(readerSession)
    const rotRes = await app.handle(
      new Request('http://localhost/api/notifications/feed-token/rotate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: '{}',
      }),
    )
    expect(rotRes.status).toBe(200)
    const rotData = (await rotRes.json()) as { token: string }
    expect(rotData.token.length).toBeGreaterThan(20)

    // Public Atom feed URL works without session cookie
    const feedRes = await app.handle(
      new Request(`http://localhost/feeds/notifications/${rotData.token}.atom?type=mention`),
    )
    expect(feedRes.status).toBe(200)
    expect(feedRes.headers.get('content-type')).toContain('application/atom+xml')
    const xml = await feedRes.text()
    expect(xml).toContain('Apple Pie')

    // Revoke feed token -> 404
    const revRes = await app.handle(
      new Request('http://localhost/api/notifications/feed-token/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: '{}',
      }),
    )
    expect(revRes.status).toBe(200)

    const revokedFeedRes = await app.handle(
      new Request(`http://localhost/feeds/notifications/${rotData.token}.atom`),
    )
    expect(revokedFeedRes.status).toBe(404)
  })

  it('blocks posting comments on Archived content with 409', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const res = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/old-tart', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ body: 'Should fail on archived item' }),
      }),
    )
    expect(res.status).toBe(409)
  })

  it('rejects oversized comment bodies (> 5,000 chars) and malformed URI params with 400, and removes legacy /thumbs route', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const oversizedRes = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/apple-pie', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ body: 'a'.repeat(5_001) }),
      }),
    )
    expect(oversizedRes.status).toBe(400)

    const badUriRes = await app.handle(
      new Request('http://localhost/api/comments/recipes/dessert/%E0%A4%A', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(badUriRes.status).toBe(400)

    const legacyThumbRes = await app.handle(
      new Request(
        `http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}/thumbs`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${adminSession}`,
            'x-csrf-token': adminCsrf,
          },
          body: '{}',
        },
      ),
    )
    expect(legacyThumbRes.status).toBe(404)
  })

  it('deletes the last comment and cleans up empty comments.md', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const res = await app.handle(
      new Request(`http://localhost/api/comments/recipes/dessert/apple-pie/${createdCommentId}`, {
        method: 'DELETE',
        headers: {
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
      }),
    )
    expect(res.status).toBe(200)
    const commentsFile = path.join(tmpDir, 'dessert', 'apple-pie', 'comments.md')
    expect(fs.existsSync(commentsFile)).toBe(false)
  })

  it('updates user Full Name & JPEG avatar on /profile and /admin/users/:id/edit and serves /avatars/:id', async () => {
    const profilePage = await app.handle(
      new Request('http://localhost/profile', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(profilePage.status).toBe(200)
    expect(await profilePage.text()).toContain('My Profile')

    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    )
    const sarahCsrf = generateCsrfToken(readerSession)
    const form = new FormData()
    form.set('_csrf', sarahCsrf)
    form.set('displayName', 'Sarah Kitchen')
    form.set('avatar', new File([tinyPng], 'sarah.png', { type: 'image/png' }))

    const updateRes = await app.handle(
      new Request('http://localhost/profile', {
        method: 'POST',
        headers: {
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': sarahCsrf,
        },
        body: form,
      }),
    )
    expect(updateRes.status).toBe(302)

    // Verify avatar is served as private JPEG
    const avatarRes = await app.handle(
      new Request('http://localhost/avatars/2', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(avatarRes.status).toBe(200)
    expect(avatarRes.headers.get('content-type')).toBe('image/jpeg')
    expect(avatarRes.headers.get('cache-control')).toContain('private')

    // Reader cannot access /admin/users/2/edit -> 403
    const forbiddenEdit = await app.handle(
      new Request('http://localhost/admin/users/2/edit', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(forbiddenEdit.status).toBe(403)

    // Super User edits Sarah's Full Name and removes avatar
    const adminEditPage = await app.handle(
      new Request('http://localhost/admin/users/2/edit', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(adminEditPage.status).toBe(200)
    expect(await adminEditPage.text()).toContain('Sarah Kitchen')

    const adminCsrf = generateCsrfToken(adminSession)
    const adminForm = new FormData()
    adminForm.set('_csrf', adminCsrf)
    adminForm.set('displayName', 'Sarah Head Chef')
    adminForm.set('email', 'sarah@example.com')
    adminForm.set('removeAvatar', '1')

    const adminSaveRes = await app.handle(
      new Request('http://localhost/admin/users/2/edit', {
        method: 'POST',
        headers: {
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: adminForm,
      }),
    )
    expect(adminSaveRes.status).toBe(302)

    // Removed avatar returns 404
    const removedRes = await app.handle(
      new Request('http://localhost/avatars/2', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(removedRes.status).toBe(404)
  })
})
