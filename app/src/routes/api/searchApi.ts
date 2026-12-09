/**
 * @file Search index API powering the Ctrl+K Global Command Palette.
 */

import { Elysia } from 'elysia'
import { buildAppUrl } from '@/config'
import { canReadContentItem, scopeFor } from '@/content/contentService'
import { type AuthUser, requirePermission, userHasPermission } from '@/guards/auth'
import { listInventoryItems } from '@/modules/inventory/inventoryService'
import { listCategories, listRecipeSummaries } from '@/modules/recipes/storage'

/**
 * Elysia router providing a lightweight JSON search index of readable recipes, categories,
 * tags, and active inventory items (when caller holds `inventory:read`).
 */
export const searchApi = new Elysia({ prefix: '/api/search' }).get(
  '/index',
  (ctx) => {
    const user = (ctx as unknown as { user?: AuthUser | null }).user
    const recipes = listRecipeSummaries().filter((r) =>
      canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
    )
    const categories = listCategories()
    const tagSet = new Set<string>()

    const items: Array<{
      type: 'recipe' | 'inventory'
      id: string
      title: string
      subtitle: string
      keywords: string
      url: string
    }> = recipes.map((r) => {
      for (const tag of r.tags) {
        tagSet.add(tag.toLowerCase())
      }
      return {
        type: 'recipe' as const,
        id: r.id,
        title: r.title,
        subtitle: `${r.category}${r.tags.length > 0 ? ` · ${r.tags.join(', ')}` : ''}`,
        keywords: [r.title, r.category, ...r.tags, r.description].join(' ').toLowerCase(),
        url: buildAppUrl(`/recipes/${r.id}`),
      }
    })

    for (const cat of categories) {
      items.push({
        type: 'recipe',
        id: `category:${cat}`,
        title: `Category: ${cat}`,
        subtitle: 'Filter recipes by category',
        keywords: `category ${cat}`.toLowerCase(),
        url: buildAppUrl(`/recipes?category=${encodeURIComponent(cat)}`),
      })
    }

    for (const tag of Array.from(tagSet).sort()) {
      items.push({
        type: 'recipe',
        id: `tag:${tag}`,
        title: `Tag: #${tag}`,
        subtitle: 'Filter recipes by tag',
        keywords: `tag #${tag}`.toLowerCase(),
        url: buildAppUrl(`/recipes/tag/${encodeURIComponent(tag)}`),
      })
    }

    if (userHasPermission(user, 'inventory:read')) {
      try {
        for (const inv of listInventoryItems({ itemType: 'ingredient' })) {
          items.push({
            type: 'inventory',
            id: `inventory:${inv.slug}`,
            title: `Inventory: ${inv.name}`,
            subtitle: `${inv.formattedQty} on hand${inv.location_path ? ` · ${inv.location_path}` : ''}`,
            keywords: `inventory ingredient ${inv.name} ${inv.slug} ${inv.location_path ?? ''}`.toLowerCase(),
            url: buildAppUrl(`/inventory/${encodeURIComponent(inv.slug)}`),
          })
        }
      } catch {
        // Ignore if inventory table not yet initialized
      }
    }

    return { items }
  },
  { beforeHandle: requirePermission('content:read') },
)
