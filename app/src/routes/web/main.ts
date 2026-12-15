/**
 * @file Web UI main routes: Home dashboard (`/`) and full-text Search (`/search`).
 */

import { Elysia } from 'elysia'
import { listSectionItems } from '@/content/bundleStorage'
import { canReadContentItem, scopeFor, userHasPermissionForScope } from '@/content/contentService'
import { listSections } from '@/content/sectionRegistry'
import { type AuthUser, requirePermission } from '@/guards/auth'
import {
  getUpdatesLookbackDays,
  getUserContentViewMap,
  listLatestDocumentComments,
  parseUtcTimestampMs,
} from '@/modules/notifications/contentViewsService'
import { listUserNotifications } from '@/modules/notifications/notificationService'
import { listRecipeSummaries } from '@/modules/recipes/storage'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function formatMountainMonthDay(isoOrDate?: string | null): string {
  const raw = (isoOrDate || '').trim()
  if (!raw) {
    return ''
  }
  const isoDateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoDateOnly) {
    return `${isoDateOnly[2]}/${isoDateOnly[3]}`
  }
  // Normalize SQLite UTC timestamps ("YYYY-MM-DD HH:MM:SS") to ISO UTC before converting to Mountain Time
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw
  const d = new Date(normalized)
  if (Number.isNaN(d.getTime())) {
    return raw
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d)
  const mm = parts.find((p) => p.type === 'month')?.value || ''
  const dd = parts.find((p) => p.type === 'day')?.value || ''
  return mm && dd ? `${mm}/${dd}` : raw
}

function formatActorExcerptSubtitle(
  actorUsername?: string | null,
  excerpt?: string | null,
  extraCount = 0,
): string {
  const actor = (actorUsername || '').trim()
  const rawExcerpt = (excerpt || '').trim()
  const parts: string[] = []
  if (actor) {
    parts.push(`@${actor}`)
  }
  if (rawExcerpt) {
    parts.push(rawExcerpt)
  }
  const base = parts.join(' · ')
  if (extraCount > 0) {
    return base ? `${base} (+${extraCount} more)` : `+${extraCount} more`
  }
  return base
}

/**
 * Elysia router for `/` (Workspace Hub) and `/search`.
 */
export const webMainRoutes = new Elysia()
  .get(
    '/',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const recipes = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )

      const allSections = listSections()
      const allSectionTitleMap = new Map<string, string>(
        allSections.map((s) => [s.sectionId.toLowerCase(), s.title]),
      )

      // 1. Index ALL currently readable documents across every section (enforcing live
      //    Plone-Lite scope + Draft/Archived visibility on every single item, including subfolders)
      const readableDocsByKey = new Map<
        string,
        {
          dedupKey: string
          title: string
          description: string
          href: string
          sectionId: string
          sectionTitle: string
          updatedAt: string
          updatedMs: number
        }
      >()
      const readableCountBySection = new Map<string, number>()

      for (const r of recipes) {
        const dedupKey = `recipes:${r.id}`
        readableDocsByKey.set(dedupKey, {
          dedupKey,
          title: r.title,
          description: r.description || '',
          href: `/recipes/${r.id}`,
          sectionId: 'recipes',
          sectionTitle: allSectionTitleMap.get('recipes') || 'Recipes',
          updatedAt: r.updatedAt,
          updatedMs: parseUtcTimestampMs(r.updatedAt),
        })
      }
      readableCountBySection.set('recipes', recipes.length)

      for (const s of allSections) {
        if (s.sectionId === 'recipes') {
          continue
        }
        let secCount = 0
        for (const item of listSectionItems(s.sectionId)) {
          if (!canReadContentItem(user, item.scopePath, item.status, item.author)) {
            continue
          }
          secCount += 1
          const dedupKey = `${s.sectionId.toLowerCase()}:${item.contentId}`
          readableDocsByKey.set(dedupKey, {
            dedupKey,
            title: item.title,
            description: item.description || '',
            href: item.pathUrl,
            sectionId: s.sectionId,
            sectionTitle: s.title,
            updatedAt: item.updatedAt,
            updatedMs: parseUtcTimestampMs(item.updatedAt),
          })
        }
        readableCountBySection.set(s.sectionId, secCount)
      }

      // Show a Content Section card only when the user has read access to that section
      // (or at least one readable item inside a subfolder of that section)
      const sectionCards = allSections
        .filter(
          (s) =>
            userHasPermissionForScope(user, 'content:read', s.scopePath) ||
            (readableCountBySection.get(s.sectionId) ?? 0) > 0,
        )
        .map((sec) => ({
          id: sec.sectionId,
          title: sec.title,
          description: sec.description,
          icon: sec.icon,
          href: `/${sec.sectionId}`,
          count: readableCountBySection.get(sec.sectionId) ?? 0,
        }))

      // Build the 3 mutually exclusive priority lists for the homepage Updates section:
      // 1. Actions (Sign-Off / @mention / Multiple) — never cleared until fulfilled
      // 2. New Comments (Comment, up to 10) — cleared when user visits the page
      // 3. New/Updated Content (View, up to 10) — cleared when user visits the page
      const lookbackDays = getUpdatesLookbackDays()
      const lookbackCutoffMs = Date.now() - lookbackDays * 86400 * 1000
      const viewMap = getUserContentViewMap(user?.id)
      const currentUsernameLower = (user?.username || '').trim().toLowerCase()

      const effectiveSeenMs = (docKey: string): number => {
        const lastViewed = viewMap.get(docKey) ?? 0
        return Math.max(lastViewed, lookbackCutoffMs)
      }

      const claimedDocKeys = new Set<string>()
      const actionRows: Array<{
        title: string
        subtitle: string
        href: string
        sectionTitle: string
        updatedMmDd: string
        actionLabel: 'Sign-Off' | '@mention' | 'Multiple'
      }> = []

      const allUrgent =
        user && user.id > 0
          ? listUserNotifications(user, { tab: 'needs_ack', limit: 100 })
          : []

      const urgentByDoc = new Map<
        string,
        { rowIndex: number; count: number; actor: string; excerpt: string }
      >()
      for (const n of allUrgent) {
        const secKey = (n.content_type || '').toLowerCase()
        const dedupKey = `${secKey}:${n.content_id}`
        // Live RBAC & existence verification: never display Actions for documents
        // the user can no longer read (e.g. reverted to Draft, archived, deleted, or revoked scope)
        const liveDoc = readableDocsByKey.get(dedupKey)
        if (secKey !== 'system' && !liveDoc) {
          continue
        }
        const existing = urgentByDoc.get(dedupKey)
        if (existing) {
          existing.count += 1
          actionRows[existing.rowIndex].actionLabel = 'Multiple'
          actionRows[existing.rowIndex].subtitle = formatActorExcerptSubtitle(
            existing.actor,
            existing.excerpt,
            existing.count - 1,
          )
          continue
        }
        claimedDocKeys.add(dedupKey)
        const isConfirmation = n.event_type === 'confirmation'
        const rowIndex = actionRows.length
        urgentByDoc.set(dedupKey, {
          rowIndex,
          count: 1,
          actor: n.actor_username || '',
          excerpt: n.excerpt || '',
        })
        actionRows.push({
          title: liveDoc?.title || n.content_title || n.content_id,
          subtitle: formatActorExcerptSubtitle(n.actor_username, n.excerpt),
          href: n.target_url,
          sectionTitle:
            liveDoc?.sectionTitle ||
            allSectionTitleMap.get(secKey) ||
            (secKey === 'recipes' ? 'Recipes' : n.content_type),
          updatedMmDd: formatMountainMonthDay(n.created_at),
          actionLabel: isConfirmation ? 'Sign-Off' : '@mention',
        })
      }

      // 2. New Comments (up to 10, mutually exclusive with Actions, cleared on page visit)
      const newCommentRows: Array<{
        title: string
        subtitle: string
        href: string
        sectionTitle: string
        updatedMmDd: string
        actionLabel: 'Comment'
      }> = []

      const latestComments = listLatestDocumentComments(lookbackDays)
      for (const c of latestComments) {
        if (newCommentRows.length >= 10) {
          break
        }
        const dedupKey = `${c.contentType}:${c.contentId}`
        if (claimedDocKeys.has(dedupKey)) {
          continue
        }
        const doc = readableDocsByKey.get(dedupKey)
        if (!doc) {
          continue
        }
        if (c.actorUsername.toLowerCase() === currentUsernameLower) {
          continue
        }
        const commentMs = parseUtcTimestampMs(c.createdAt)
        if (commentMs <= effectiveSeenMs(dedupKey)) {
          continue
        }
        claimedDocKeys.add(dedupKey)
        newCommentRows.push({
          title: doc.title || c.contentTitle,
          subtitle: formatActorExcerptSubtitle(c.actorUsername, c.excerpt),
          href: c.targetUrl || doc.href,
          sectionTitle: doc.sectionTitle,
          updatedMmDd: formatMountainMonthDay(c.createdAt),
          actionLabel: 'Comment',
        })
      }

      // 3. New/Updated Content (up to 10, mutually exclusive with Actions & New Comments, cleared on page visit)
      const newContentRows: Array<{
        title: string
        subtitle: string
        href: string
        sectionTitle: string
        updatedMmDd: string
        actionLabel: 'View'
      }> = []

      const sortedDocs = Array.from(readableDocsByKey.values()).sort(
        (a, b) => b.updatedMs - a.updatedMs,
      )
      for (const doc of sortedDocs) {
        if (newContentRows.length >= 10) {
          break
        }
        if (claimedDocKeys.has(doc.dedupKey)) {
          continue
        }
        if (doc.updatedMs <= effectiveSeenMs(doc.dedupKey)) {
          continue
        }
        claimedDocKeys.add(doc.dedupKey)
        newContentRows.push({
          title: doc.title,
          subtitle: '',
          href: doc.href,
          sectionTitle: doc.sectionTitle,
          updatedMmDd: formatMountainMonthDay(doc.updatedAt),
          actionLabel: 'View',
        })
      }

      // 4. Other Recent: all remaining readable content (ignoring 14-day lookback & visited state),
      //    minimum 3 rows when above sections total >= 15, expanding up to 20 (20 - aboveCount) below 15
      const aboveCount = actionRows.length + newCommentRows.length + newContentRows.length
      const otherRecentLimit = aboveCount >= 15 ? 3 : Math.min(20, 20 - aboveCount)
      const otherRecentRows: Array<{
        title: string
        subtitle: string
        href: string
        sectionTitle: string
        updatedMmDd: string
        actionLabel: 'View'
      }> = []

      for (const doc of sortedDocs) {
        if (otherRecentRows.length >= otherRecentLimit) {
          break
        }
        if (claimedDocKeys.has(doc.dedupKey)) {
          continue
        }
        claimedDocKeys.add(doc.dedupKey)
        otherRecentRows.push({
          title: doc.title,
          subtitle: '',
          href: doc.href,
          sectionTitle: doc.sectionTitle,
          updatedMmDd: formatMountainMonthDay(doc.updatedAt),
          actionLabel: 'View',
        })
      }

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('index.pug', {
        title: 'Home',
        actionRows,
        newCommentRows,
        newContentRows,
        otherRecentRows,
        lookbackDays,
        sectionCards,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/search',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const q = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : ''
      const lowered = q.toLowerCase()
      const all = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )
      const results = lowered
        ? all.filter(
            (r) =>
              r.title.toLowerCase().includes(lowered) ||
              r.description.toLowerCase().includes(lowered) ||
              r.category.toLowerCase().includes(lowered) ||
              r.tags.some((t) => t.toLowerCase().includes(lowered)),
          )
        : []

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('recipes.pug', {
        title: q ? `Search: ${q}` : 'Search Recipes',
        recipes: results,
        canCreateRecipe: userHasPermissionForScope(user, 'content:create', '/recipes'),
        categories: Array.from(new Set(all.map((r) => r.category))).sort(),
        activeCategory: '',
        activeTag: '',
        searchQuery: q,
        page: 1,
        totalPages: 1,
        totalCount: results.length,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
