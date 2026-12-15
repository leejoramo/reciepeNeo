/**
 * @file Web UI main routes: Home dashboard (`/`) and full-text Search (`/search`).
 */

import { Elysia } from 'elysia'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import { listSectionItems } from '@/content/bundleStorage'
import { canReadContentItem, scopeFor, userHasPermissionForScope } from '@/content/contentService'
import { listSections } from '@/content/sectionRegistry'
import { getDatabase } from '@/database/sqlite'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { getAuthorInitials } from '@/modules/comments/parser'
import { listUserNotifications } from '@/modules/notifications/notificationService'
import { listRecipeSummaries } from '@/modules/recipes/storage'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

interface HomeAuthorProfile {
  displayName: string
  avatarUrl: string | null
  initials: string
}

function loadHomeAuthorMap(): Map<string, HomeAuthorProfile> {
  const map = new Map<string, HomeAuthorProfile>()
  try {
    const rows = getDatabase()
      .query<{ id: number; username: string; display_name: string; avatar_version: number }, []>(
        'SELECT id, lower(username) AS username, display_name, avatar_version FROM users',
      )
      .all()
    for (const row of rows) {
      const displayName = (row.display_name || row.username).trim()
      map.set(row.username, {
        displayName,
        avatarUrl: buildUserAvatarUrl(row.id, row.avatar_version),
        initials: getAuthorInitials(displayName, row.username),
      })
    }
  } catch {
    // Fallback to raw username if DB is unavailable
  }
  return map
}

function formatMountainDateMmDdYyyy(publishedAt?: string | null, updatedAt?: string | null): string {
  const raw = (publishedAt || '').trim()
  const isoDateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoDateOnly) {
    return `${isoDateOnly[2]}-${isoDateOnly[3]}-${isoDateOnly[1]}`
  }
  const candidate = raw || (updatedAt || '').trim()
  if (!candidate) {
    return ''
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(candidate)
    ? `${candidate.replace(' ', 'T')}Z`
    : candidate
  const d = new Date(normalized)
  if (Number.isNaN(d.getTime())) {
    return raw
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
  }).formatToParts(d)
  const mm = parts.find((p) => p.type === 'month')?.value || ''
  const dd = parts.find((p) => p.type === 'day')?.value || ''
  const yyyy = parts.find((p) => p.type === 'year')?.value || ''
  return mm && dd && yyyy ? `${mm}-${dd}-${yyyy}` : raw
}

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

      // 1. Readable content sections
      const readableSections = listSections().filter((s) =>
        userHasPermissionForScope(user, 'content:read', s.scopePath),
      )
      const sectionCards = readableSections.map((sec) => {
        const count =
          sec.sectionId === 'recipes'
            ? recipes.length
            : listSectionItems(sec.sectionId).filter((i) =>
                canReadContentItem(user, i.scopePath, i.status, i.author),
              ).length
        return {
          id: sec.sectionId,
          title: sec.title,
          description: sec.description,
          icon: sec.icon,
          href: `/${sec.sectionId}`,
          count,
        }
      })

      const sectionTitleMap = new Map<string, string>(
        readableSections.map((s) => [s.sectionId.toLowerCase(), s.title]),
      )

      const authorMap = loadHomeAuthorMap()
      const recentBlogPosts = listSectionItems('blog')
        .filter((i) => canReadContentItem(user, i.scopePath, i.status, i.author))
        .slice(0, 4)
        .map((post) => {
          const authorKey = (post.author || '').trim().toLowerCase()
          const authorProfile = authorKey
            ? authorMap.get(authorKey) || {
                displayName: post.author || '',
                avatarUrl: null,
                initials: getAuthorInitials(post.author || '', post.author || ''),
              }
            : null
          return {
            ...post,
            authorProfile,
            publishedDateDisplay: formatMountainDateMmDdYyyy(post.publishedAt, post.updatedAt),
          }
        })

      // Unified "Recent Updates Across the Site" feed:
      // 1. Pin pending Confirmations ("Sign-Off"), @Mentions ("@mention"), or "Multiple" when a doc has >1 pending
      // 2. Fill remaining slots (up to 10 rows total) with recent updates across all readable sections ("View")
      // 3. Deduplicate by document path so urgent items never appear twice
      const seenDocPaths = new Set<string>()
      const siteActivityRows: Array<{
        title: string
        href: string
        sectionTitle: string
        updatedMmDd: string
        actionLabel: 'Sign-Off' | '@mention' | 'Multiple' | 'View'
        isUrgent: boolean
      }> = []

      const allUrgentForTable =
        user && user.id > 0
          ? listUserNotifications(user, { tab: 'needs_ack', limit: 50 })
          : []

      const urgentByDoc = new Map<
        string,
        {
          rowIndex: number
          count: number
        }
      >()

      for (const n of allUrgentForTable) {
        const basePath = (n.target_url || '').split('#')[0]
        const dedupKey = `${n.content_type}:${n.content_id}`
        const existing = urgentByDoc.get(dedupKey)
        if (existing) {
          existing.count += 1
          siteActivityRows[existing.rowIndex].actionLabel = 'Multiple'
          continue
        }
        seenDocPaths.add(dedupKey)
        if (basePath) {
          seenDocPaths.add(basePath)
        }
        const isConfirmation = n.event_type === 'confirmation'
        const secKey = (n.content_type || '').toLowerCase()
        const rowIndex = siteActivityRows.length
        urgentByDoc.set(dedupKey, { rowIndex, count: 1 })
        siteActivityRows.push({
          title: n.content_title || n.content_id,
          href: n.target_url,
          sectionTitle:
            sectionTitleMap.get(secKey) || (secKey === 'recipes' ? 'Recipes' : n.content_type),
          updatedMmDd: formatMountainMonthDay(n.created_at),
          actionLabel: isConfirmation ? 'Sign-Off' : '@mention',
          isUrgent: true,
        })
      }

      const allRecentContent: Array<{
        dedupKey: string
        title: string
        href: string
        sectionTitle: string
        updatedAt: string
      }> = []

      for (const r of recipes) {
        allRecentContent.push({
          dedupKey: `recipes:${r.id}`,
          title: r.title,
          href: `/recipes/${r.id}`,
          sectionTitle: sectionTitleMap.get('recipes') || 'Recipes',
          updatedAt: r.updatedAt,
        })
      }

      for (const s of readableSections) {
        if (s.sectionId === 'recipes') {
          continue
        }
        for (const item of listSectionItems(s.sectionId)) {
          if (!canReadContentItem(user, item.scopePath, item.status, item.author)) {
            continue
          }
          allRecentContent.push({
            dedupKey: `${s.sectionId}:${item.contentId}`,
            title: item.title,
            href: item.pathUrl,
            sectionTitle: s.title,
            updatedAt: item.updatedAt,
          })
        }
      }

      allRecentContent.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const maxRows = Math.max(10, siteActivityRows.length)
      for (const doc of allRecentContent) {
        if (siteActivityRows.length >= maxRows) {
          break
        }
        if (seenDocPaths.has(doc.dedupKey) || seenDocPaths.has(doc.href)) {
          continue
        }
        seenDocPaths.add(doc.dedupKey)
        siteActivityRows.push({
          title: doc.title,
          href: doc.href,
          sectionTitle: doc.sectionTitle,
          updatedMmDd: formatMountainMonthDay(doc.updatedAt),
          actionLabel: 'View',
          isUrgent: false,
        })
      }

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('index.pug', {
        title: 'Home',
        siteActivityRows,
        recentBlogPosts,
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
