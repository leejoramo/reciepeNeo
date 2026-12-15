import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildUserAvatarUrl,
  getUserAvatarBlob,
  processAvatarBuffer,
} from '@/auth/avatarService'
import { createUser, getUserGrants, grantRole, updateUserProfile } from '@/auth/rbacService'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import type { AuthUser, Permission } from '@/guards/auth'
import {
  getCommentType,
  summarizeConfirmationResponses,
} from '@/modules/comments/commentTypes'
import { parseEditorConfirmationForm } from '@/modules/comments/editorConfirmation'
import {
  getUpdatesLookbackDays,
  getUserContentViewMap,
  parseUtcTimestampMs,
  recordUserContentView,
  setUpdatesLookbackDays,
} from '@/modules/notifications/contentViewsService'
import { countBundleComments, markdownCommentStore } from '@/modules/comments/markdownStore'
import type { CommentEntry } from '@/modules/comments/types'
import {
  buildCommentExcerpt,
  extractMentions,
  generateCommentId,
  getAuthorInitials,
  groupCommentThreads,
  parseCommentsMarkdown,
  renderCommentHtml,
  serializeCommentsMarkdown,
  stripBlockMarkdown,
} from '@/modules/comments/parser'
import {
  acknowledgeNotification,
  emitNotificationEvent,
  getUnreadCounts,
  getUserByFeedToken,
  isFeedLoginFresh,
  listUserNotifications,
  markCategoryRead,
  renderAtomFeedXml,
  renderAtomReauthNoticeXml,
  revokeUserFeedToken,
  rotateUserFeedToken,
  toggleMuteTarget,
} from '@/modules/notifications/notificationService'
import {
  formatMountainTimestamp,
  formatRelativeMountainTime,
  isMountainTimestampOlderThanDays,
} from '@/utils/timeZone'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-comments-unit-'))
const prevEnv = {
  SQLITE_DB_PATH: process.env.SQLITE_DB_PATH,
  RECIPES_DIR: process.env.RECIPES_DIR,
  GIT_ENABLED: process.env.GIT_ENABLED,
}

describe('Comments Markdown parser, sanitizer, and file store', () => {
  beforeAll(() => {
    process.env.RECIPES_DIR = tmpDir
    process.env.GIT_ENABLED = 'false'
  })

  it('formats Mountain Time timestamps as YYYY-MM-DD HH:MM:SS and relative labels', () => {
    const winter = new Date('2026-01-15T19:30:45.000Z')
    expect(formatMountainTimestamp(winter)).toBe('2026-01-15 12:30:45')

    const summer = new Date('2026-07-15T19:30:45.000Z')
    expect(formatMountainTimestamp(summer)).toBe('2026-07-15 13:30:45')

    const refNow = new Date('2026-12-07T23:00:00.000Z') // 16:00:00 MST
    expect(formatRelativeMountainTime('2026-12-07 15:59:30', refNow)).toBe('just now')
    expect(formatRelativeMountainTime('2026-12-07 15:46:00', refNow)).toBe('14m ago')
    expect(formatRelativeMountainTime('2026-12-07 13:00:00', refNow)).toBe('3h ago')
    expect(formatRelativeMountainTime('2026-12-06 10:00:00', refNow)).toBe('Yesterday')
    expect(formatRelativeMountainTime('2026-12-03 10:00:00', refNow)).toBe('4d ago')
    expect(formatRelativeMountainTime('2026-10-15 10:00:00', refNow)).toBe('Oct 15')
    expect(formatRelativeMountainTime('2025-10-15 10:00:00', refNow)).toBe('Oct 15, 2025')
    expect(getAuthorInitials('Betty Cooper', 'betty')).toBe('BC')
    expect(getAuthorInitials('', 'lee')).toBe('LE')
    expect(isMountainTimestampOlderThanDays('2026-12-02 10:00:00', 7, refNow)).toBe(false)
    expect(isMountainTimestampOlderThanDays('2026-11-29 10:00:00', 7, refNow)).toBe(true)
  })

  it('generates short c_<hex> comment IDs', () => {
    const id = generateCommentId()
    expect(id).toMatch(/^c_[a-f0-9]{6}$/)
  })

  it('extracts unique lowercase @mentions while ignoring email addresses and #tags', () => {
    const md =
      'Hey @Lee and @Sarah.J, email lee@example.com or check #dinner and @lee again!'
    expect(extractMentions(md)).toEqual(['lee', 'sarah.j'])
  })

  it('strips block-level Markdown constructs and blocks nested blockquote/heading spoofing', () => {
    const raw = [
      '### Heading Title',
      '## ## 2026-12-08 12:00:00 · @admin · id:c_spoof1',
      '> Quoted text',
      '>> reactions: 👍 @admin',
      '> > resolved: @admin · 2026-12-08 12:00:00',
      '- Bullet one',
      '1. Ordered two',
      '```js',
      'alert(1)',
      '```',
      '![alt](https://example.com/a.png)',
      '---',
      'Keep **bold** and `code` and @lee.',
    ].join('\n')

    const cleaned = stripBlockMarkdown(raw)
    expect(cleaned).not.toContain('###')
    expect(cleaned).not.toContain('##')
    expect(cleaned).not.toContain('```')
    expect(cleaned).not.toContain('![alt]')
    expect(cleaned).not.toMatch(/^>/m)
    expect(cleaned).toContain('Heading Title')
    expect(cleaned).toContain('reactions: 👍 @admin')
    expect(cleaned).toContain('Keep **bold** and `code` and @lee.')
  })

  it('sanitizes comment HTML strictly to inline elements, blocks XSS, and renders @mentions with avatars', () => {
    const md =
      'Try **smoked paprika** with _cream_, ~~salt~~, `350F`, [safe](https://example.com), [bad](&#x6a;avascript:alert(1)), <script>alert(1)</script> cc @sarah and @lee'
    const profiles = new Map([
      ['sarah', { displayName: 'Sarah Chef', avatarUrl: '/avatars/2?v=1', initials: 'SC' }],
      ['lee', { displayName: 'Lee', avatarUrl: null, initials: 'LE' }],
    ])
    const html = renderCommentHtml(md, profiles)

    expect(html).toContain('<strong>smoked paprika</strong>')
    expect(html).toContain('<em>cream</em>')
    expect(html).toContain('<del>salt</del>')
    expect(html).toContain('<code>350F</code>')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<script')
    expect(html).toContain(
      '<span class="mention" data-mention="sarah" title="@sarah"><img class="mention-avatar-img" src="/avatars/2?v=1" alt="" width="26" height="26">sarah</span>',
    )
    expect(html).toContain(
      '<span class="mention" data-mention="lee" title="@lee"><span class="mention-avatar" aria-hidden="true">@</span>lee</span>',
    )
  })

  it('round-trips comments.md preserving timestamps, authors, IDs, editedAt, and multi-paragraph bodies', () => {
    const items: CommentEntry[] = [
      {
        id: 'c_11aa22',
        timestamp: '2026-12-07 14:15:00',
        author: 'lee',
        bodyMarkdown: 'First paragraph.\n\nSecond paragraph with **bold**.',
        mentions: [],
      },
      {
        id: 'c_33bb44',
        timestamp: '2026-12-07 14:20:00',
        author: 'sarah',
        editedAt: '2026-12-07 14:25:10',
        bodyMarkdown: 'Thanks @lee!',
        mentions: ['lee'],
        reactions: { '👍': ['betty', 'veronica'], '❤️': ['lee'] },
        resolvedBy: 'lee',
        resolvedAt: '2026-12-07 16:00:00',
      },
      {
        id: 'c_55cc66',
        parentId: 'c_11aa22',
        timestamp: '2026-12-07 14:26:00',
        author: 'betty',
        bodyMarkdown: 'Reply grouped under first comment!',
        mentions: [],
        reactions: { '🎉': ['lee'] },
      },
    ]

    const md = serializeCommentsMarkdown(items)
    expect(md).toContain('> reactions: 👍 @betty, @veronica | ❤️ @lee')
    expect(md).toContain('> resolved: @lee · 2026-12-07 16:00:00')
    expect(md).toContain('### 2026-12-07 14:26:00 · @betty · id:c_55cc66 · reply-to:c_11aa22')
    // Reply should be grouped directly beneath its parent (c_11aa22), before c_33bb44
    expect(md.indexOf('id:c_55cc66')).toBeLessThan(md.indexOf('id:c_33bb44'))
    const parsed = parseCommentsMarkdown(md)
    expect(parsed).toEqual([items[0], items[2], items[1]])

    // groupCommentThreads pairs replies under parents and splits older resolved threads
    const grouped = groupCommentThreads([
      { id: 'c_open1', isCollapsedResolved: false },
      { id: 'c_reply1', parentId: 'c_open1', isCollapsedResolved: false },
      { id: 'c_old1', isCollapsedResolved: true },
      { id: 'c_old_reply', parentId: 'c_old1', isCollapsedResolved: false },
    ])
    expect(grouped.visibleThreads).toHaveLength(1)
    expect(grouped.visibleThreads[0].parent.id).toBe('c_open1')
    expect(grouped.visibleThreads[0].replies.map((r) => r.id)).toEqual(['c_reply1'])
    expect(grouped.olderResolvedThreads).toHaveLength(1)
    expect(grouped.olderResolvedThreads[0].parent.id).toBe('c_old1')
    expect(grouped.olderResolvedThreads[0].replies.map((r) => r.id)).toEqual(['c_old_reply'])

    expect(buildCommentExcerpt('Line **one**\n\nLine _two_')).toBe('Line one Line two')
    expect(buildCommentExcerpt('a'.repeat(160)).endsWith('...')).toBe(true)
  })

  it('writes comments.md, counts comments fast, and removes the file from disk when empty', async () => {
    const folder = path.join(tmpDir, 'main-dish', 'filled-bell-pepper')
    fs.mkdirSync(folder, { recursive: true })
    const filePath = path.join(folder, 'comments.md')

    await markdownCommentStore.saveAll(
      'recipes',
      'main-dish/filled-bell-pepper',
      [
        {
          id: 'c_abcdef',
          timestamp: '2026-12-07 15:00:00',
          author: 'lee',
          bodyMarkdown: 'Great recipe!',
          mentions: [],
        },
      ],
      'Comment added',
    )
    expect(fs.existsSync(filePath)).toBe(true)
    expect(countBundleComments(tmpDir, 'main-dish', 'filled-bell-pepper')).toBe(1)
    expect(markdownCommentStore.list('recipes', 'main-dish/filled-bell-pepper').length).toBe(1)

    await markdownCommentStore.saveAll(
      'recipes',
      'main-dish/filled-bell-pepper',
      [],
      'Comment deleted',
    )
    expect(fs.existsSync(filePath)).toBe(false)
    expect(countBundleComments(tmpDir, 'main-dish', 'filled-bell-pepper')).toBe(0)
    expect(markdownCommentStore.list('recipes', 'main-dish/filled-bell-pepper')).toEqual([])
  })
})

function toAuthUser(row: {
  id: number
  username: string
  email: string
  display_name?: string
}): AuthUser {
  const { groups, grants } = getUserGrants(row.id)
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name || row.username,
    groups,
    roles: Array.from(new Set(grants.map((g) => g.roleName))),
    permissions: new Set<Permission>(grants.flatMap((g) => g.permissions as Permission[])),
    grants,
  }
}

describe('NotificationService hybrid watermarks, @mention acks, mute, and Atom feeds', () => {
  let leeUser: AuthUser
  let sarahUser: AuthUser
  let bobUser: AuthUser

  beforeAll(async () => {
    process.env.SQLITE_DB_PATH = ':memory:'
    closeDatabase()
    runMigrations(getDatabase())

    const lee = await createUser({
      username: 'lee',
      email: 'lee@example.com',
      displayName: 'Lee',
      password: 'Password123!',
    })
    const sarah = await createUser({
      username: 'sarah',
      email: 'sarah@example.com',
      displayName: 'Sarah',
      password: 'Password123!',
    })
    const bob = await createUser({
      username: 'bob',
      email: 'bob@example.com',
      displayName: 'Bob',
      password: 'Password123!',
    })

    grantRole('user', lee.id, 'Super User', '/')
    grantRole('user', sarah.id, 'Reader', '/recipes')
    grantRole('user', bob.id, 'Reader', '/recipes')

    leeUser = toAuthUser(lee)
    sarahUser = toAuthUser(sarah)
    bobUser = toAuthUser(bob)
  })

  afterAll(() => {
    closeDatabase()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
  })

  it('preserves direct @mentions across bulk Mark All Comments Read until explicitly acknowledged', () => {
    const eventId = emitNotificationEvent({
      eventType: 'comment',
      actorUserId: leeUser.id,
      actorUsername: leeUser.username,
      contentType: 'recipes',
      contentId: 'dessert/creme-brulee',
      contentTitle: 'Creme Brulee',
      refId: 'c_111111',
      targetUrl: '/recipes/dessert/creme-brulee#comment-c_111111',
      excerpt: 'Hey @sarah please check the torch time.',
      scopePath: '/recipes/dessert/creme-brulee',
      itemStatus: 'Published',
      itemAuthor: 'lee',
      requireAckUserIds: [sarahUser.id],
    })

    expect(getUnreadCounts(sarahUser)).toEqual({
      needsAckCount: 1,
      unreadCount: 0,
      totalBadgeCount: 1,
    })
    expect(getUnreadCounts(bobUser)).toEqual({
      needsAckCount: 0,
      unreadCount: 1,
      totalBadgeCount: 1,
    })
    expect(getUnreadCounts(leeUser).totalBadgeCount).toBe(0)

    // Bulk mark-read clears Bob's comment but NEVER clears Sarah's direct @mention
    markCategoryRead(bobUser.id, 'comment')
    expect(getUnreadCounts(bobUser).totalBadgeCount).toBe(0)

    markCategoryRead(sarahUser.id, 'comment')
    expect(getUnreadCounts(sarahUser).needsAckCount).toBe(1)

    // Explicit acknowledgment clears Sarah's @mention
    acknowledgeNotification(sarahUser.id, eventId)
    expect(getUnreadCounts(sarahUser).needsAckCount).toBe(0)
    expect(getUnreadCounts(sarahUser).totalBadgeCount).toBe(0)
  })

  it('mutes general comments on a thread while allowing direct @mentions to break through', () => {
    expect(toggleMuteTarget(bobUser.id, 'recipes', 'main-dish/filled-bell-pepper')).toBe(true)

    emitNotificationEvent({
      eventType: 'comment',
      actorUserId: leeUser.id,
      actorUsername: leeUser.username,
      contentType: 'recipes',
      contentId: 'main-dish/filled-bell-pepper',
      contentTitle: 'Filled Bell Pepper',
      refId: 'c_222222',
      targetUrl: '/recipes/main-dish/filled-bell-pepper#comment-c_222222',
      excerpt: 'Added extra garlic.',
      scopePath: '/recipes/main-dish/filled-bell-pepper',
      itemStatus: 'Published',
      itemAuthor: 'lee',
      requireAckUserIds: [],
    })
    expect(getUnreadCounts(bobUser).totalBadgeCount).toBe(0)

    emitNotificationEvent({
      eventType: 'comment',
      actorUserId: leeUser.id,
      actorUsername: leeUser.username,
      contentType: 'recipes',
      contentId: 'main-dish/filled-bell-pepper',
      contentTitle: 'Filled Bell Pepper',
      refId: 'c_333333',
      targetUrl: '/recipes/main-dish/filled-bell-pepper#comment-c_333333',
      excerpt: 'Hey @bob can you review this?',
      scopePath: '/recipes/main-dish/filled-bell-pepper',
      itemStatus: 'Published',
      itemAuthor: 'lee',
      requireAckUserIds: [bobUser.id],
    })
    expect(getUnreadCounts(bobUser).needsAckCount).toBe(1)
  })

  it('filters out Draft notifications from Readers who cannot read the parent item', () => {
    emitNotificationEvent({
      eventType: 'comment',
      actorUserId: leeUser.id,
      actorUsername: leeUser.username,
      contentType: 'recipes',
      contentId: 'dessert/secret-draft',
      contentTitle: 'Secret Draft',
      refId: 'c_444444',
      targetUrl: '/recipes/dessert/secret-draft#comment-c_444444',
      excerpt: 'Internal draft note.',
      scopePath: '/recipes/dessert/secret-draft',
      itemStatus: 'Draft',
      itemAuthor: 'lee',
      requireAckUserIds: [],
    })

    const sarahItems = listUserNotifications(sarahUser, { tab: 'all', filterType: 'all', limit: 50 })
    expect(sarahItems.some((i) => i.content_id === 'dessert/secret-draft')).toBe(false)
  })

  it('rotates, resolves, renders Atom 1.0 XML, and revokes per-user feed tokens', () => {
    const token = rotateUserFeedToken(bobUser.id)
    expect(token.length).toBeGreaterThan(20)

    const resolvedRow = getUserByFeedToken(token)
    expect(resolvedRow?.username).toBe('bob')

    const resolvedUser = toAuthUser(resolvedRow!)
    const items = listUserNotifications(resolvedUser, {
      tab: 'all',
      filterType: 'mention',
      limit: 50,
    })
    const xml = renderAtomFeedXml(
      resolvedUser,
      items,
      'http://localhost:3000',
      `http://localhost:3000/feeds/notifications/${token}.atom?type=mention`,
    )
    expect(xml).toContain('xmlns="http://www.w3.org/2005/Atom"')
    expect(xml).toContain('[@Mention] lee on Filled Bell Pepper')
    expect(xml).toContain('<author><name>lee</name></author>')

    // Rotating invalidates the previous token
    const nextToken = rotateUserFeedToken(bobUser.id)
    expect(getUserByFeedToken(token)).toBeNull()
    expect(getUserByFeedToken(nextToken)?.username).toBe('bob')

    // Revoking invalidates the current token
    revokeUserFeedToken(bobUser.id)
    expect(getUserByFeedToken(nextToken)).toBeNull()
  })

  it('processes PNG avatar uploads into 160x160 JPEG in SQLite, rejects SVG/GIF, and supports removal', async () => {
    const tinyPng = new Uint8Array(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    )

    const jpegBytes = await processAvatarBuffer(tinyPng, 'avatar.png', 'image/png')
    // JPEG SOI magic bytes: 0xFF 0xD8
    expect(jpegBytes[0]).toBe(0xff)
    expect(jpegBytes[1]).toBe(0xd8)

    await expect(
      processAvatarBuffer(new TextEncoder().encode('<svg/>'), 'bad.svg', 'image/svg+xml'),
    ).rejects.toThrow()
    await expect(
      processAvatarBuffer(tinyPng, 'bad.gif', 'image/gif'),
    ).rejects.toThrow()

    const updated = await updateUserProfile(sarahUser.id, {
      displayName: 'Sarah Chef Updated',
      avatarBlob: jpegBytes,
    })
    expect(updated?.display_name).toBe('Sarah Chef Updated')
    expect(updated?.avatar_version).toBe(1)
    expect(buildUserAvatarUrl(sarahUser.id, updated?.avatar_version)).toContain(
      `/avatars/${sarahUser.id}?v=1`,
    )

    const stored = getUserAvatarBlob(sarahUser.id)
    expect(stored?.mime).toBe('image/jpeg')
    expect(stored?.blob[0]).toBe(0xff)

    const cleared = await updateUserProfile(sarahUser.id, { removeAvatar: true })
    expect(cleared?.avatar_version).toBe(0)
    expect(getUserAvatarBlob(sarahUser.id)).toBeNull()
  })

  it('round-trips Confirmation comments (type:confirmation + > response: lines) and validates via CommentTypeRegistry', () => {
    const md = serializeCommentsMarkdown([
      {
        id: 'c_cf1122',
        commentType: 'confirmation',
        timestamp: '2026-12-10 15:15:00',
        author: 'lee',
        bodyMarkdown: 'Please confirm you read the updated allergen notes.',
        mentions: [],
        responses: [
          { username: 'sarah', status: 'confirmed', timestamp: '2026-12-10 15:22:00' },
          { username: 'bob', status: 'pending' },
        ],
      },
    ])

    expect(md).toContain('## 2026-12-10 15:15:00 · @lee · id:c_cf1122 · type:confirmation')
    expect(md).toContain('> response: @sarah · confirmed · 2026-12-10 15:22:00')
    expect(md).toContain('> response: @bob · pending')

    const parsed = parseCommentsMarkdown(md)
    expect(parsed.length).toBe(1)
    expect(parsed[0].commentType).toBe('confirmation')
    expect(parsed[0].responses).toEqual([
      { username: 'sarah', status: 'confirmed', timestamp: '2026-12-10 15:22:00' },
      { username: 'bob', status: 'pending' },
    ])

    const summary = summarizeConfirmationResponses(parsed[0].responses ?? [])
    expect(summary).toEqual({
      total: 2,
      completed: 1,
      pending: 1,
      allCompleted: false,
      label: '1 / 2 confirmed',
    })

    // Inactive pending user does not block 100% auto-resolve
    const summaryWithInactive = summarizeConfirmationResponses(
      parsed[0].responses ?? [],
      new Set(['bob']),
    )
    expect(summaryWithInactive).toEqual({
      total: 1,
      completed: 1,
      pending: 0,
      allCompleted: true,
      label: 'All 1 confirmed',
    })

    // Confirmations disable @mention pill rendering
    const plainHtml = renderCommentHtml('Hey @sarah please confirm', new Set(['sarah']), {
      disableMentions: true,
    })
    expect(plainHtml).not.toContain('data-mention=')
    expect(plainHtml).toContain('@sarah')

    const ackedHtml = renderCommentHtml(
      'Hey @sarah and @bob and @lee',
      new Set(['sarah', 'bob', 'lee']),
      {
        ackedUsernames: new Set(['sarah']),
        authorUsername: 'lee',
      },
    )
    expect(ackedHtml).toContain('class="mention is-acked" data-mention="sarah"')
    expect(ackedHtml).toContain('<span class="mention-ack-status" aria-hidden="true">✓</span>')
    expect(ackedHtml).toContain('class="mention is-pending" data-mention="bob"')
    expect(ackedHtml).toContain('<span class="mention-ack-status" aria-hidden="true">○</span>')
    // Self-mention by comment author does not show a pending circle
    expect(ackedHtml).toContain('class="mention" data-mention="lee"')

    const confType = getCommentType('confirmation')
    expect(confType).not.toBeNull()
    expect(confType?.topLevelOnly).toBe(true)
    expect(confType?.autoResolveOnComplete).toBe(true)
    expect(confType?.allowMentions).toBe(false)
    expect(confType?.allowReactions).toBe(false)
    expect(confType?.publishedOnly).toBe(true)
    expect(confType?.canUserRespond?.(parsed[0], 'bob')).toBe(true)
    expect(confType?.canUserRespond?.(parsed[0], 'sarah')).toBe(false)
    expect(confType?.canUserRespond?.(parsed[0], 'lee')).toBe(false)

    const parsedForm = parseEditorConfirmationForm({
      confirmOnSave: '1',
      confirmUsers: ['Sarah', 'bob', 'sarah'],
      confirmGroups: ['2', 'bad', '2'],
      confirmMessage: '  Please sign off before Friday.  ',
    })
    expect(parsedForm.enabled).toBe(true)
    expect(parsedForm.explicitUsernames).toEqual(['sarah', 'bob'])
    expect(parsedForm.groupIds).toEqual([2])
    expect(parsedForm.customMessage).toBe('Please sign off before Friday.')

    // contentViewsService: lookback window & per-user content views
    const db = getDatabase()
    expect(getUpdatesLookbackDays(db)).toBe(14)
    expect(setUpdatesLookbackDays(21, db)).toBe(21)
    expect(getUpdatesLookbackDays(db)).toBe(21)
    expect(setUpdatesLookbackDays(999, db)).toBe(365)
    expect(parseUtcTimestampMs('2026-12-15 10:00:00')).toBeGreaterThan(0)
    recordUserContentView(1, 'recipes', 'breakfast/pancakes', db)
    const views = getUserContentViewMap(1, db)
    expect(views.has('recipes:breakfast/pancakes')).toBe(true)
  })

  it('enforces RSS/Atom login freshness, token-free feed IDs, and permanent UUID entry IDs', () => {
    const now = new Date('2026-12-14T12:00:00Z')
    expect(isFeedLoginFresh('2026-12-01 10:00:00', 30, now)).toBe(true)
    expect(isFeedLoginFresh('2026-11-01 10:00:00', 30, now)).toBe(false)
    expect(isFeedLoginFresh(null, 30, now)).toBe(false)
    expect(isFeedLoginFresh(null, 0, now)).toBe(true)

    const xmlA = renderAtomFeedXml(
      { id: 42, username: 'lee' },
      [
        {
          id: 7,
          guid: '019b1234-5678-7abc-8def-1234567890ab',
          event_type: 'comment',
          content_type: 'recipes',
          content_id: 'dessert/cake',
          content_title: 'Cake',
          scope_path: '/recipes/dessert/cake',
          item_status: 'Published',
          item_author: 'lee',
          ref_id: 'c_1',
          actor_user_id: 2,
          actor_username: 'sarah',
          excerpt: 'Looks great!',
          target_url: '/recipes/dessert/cake#comment-c_1',
          created_at: '2026-12-14 10:00:00',
          requiresAck: false,
          isAcked: false,
          isUnread: true,
          isMuted: false,
        },
      ],
      'https://recipes.example.com',
      'https://recipes.example.com/feeds/notifications/rs_feed_tokenA.atom',
    )
    const xmlB = renderAtomFeedXml(
      { id: 42, username: 'lee' },
      [],
      'https://recipes.example.com',
      'https://recipes.example.com/feeds/notifications/rs_feed_tokenB.atom',
    )
    // Feed ID is permanent and token-free across rotations
    expect(xmlA).toContain('<id>urn:recipeneo:feed:notifications:42</id>')
    expect(xmlB).toContain('<id>urn:recipeneo:feed:notifications:42</id>')
    expect(xmlA).not.toContain('<id>https://recipes.example.com/feeds/')
    // Entry ID uses permanent UUID
    expect(xmlA).toContain('<id>urn:uuid:019b1234-5678-7abc-8def-1234567890ab</id>')

    // Stale login notice preserves feed ID and uses deterministic notice ID
    const noticeXml = renderAtomReauthNoticeXml(
      { id: 42, username: 'lee', lastLoginAt: '2026-10-01 08:00:00' },
      'https://recipes.example.com/login',
      'https://recipes.example.com/feeds/notifications/rs_feed_tokenB.atom',
      30,
    )
    expect(noticeXml).toContain('<id>urn:recipeneo:feed:notifications:42</id>')
    expect(noticeXml).toContain('<id>urn:recipeneo:feed-notice:reauth:42:2026-10-01_08_00_00</id>')
    expect(noticeXml).toContain('Action Required: Sign in to recipeNeo to resume your feed')
  })
})
