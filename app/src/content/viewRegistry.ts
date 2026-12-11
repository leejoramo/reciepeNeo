/**
 * @file Pluggable Reusable View Registry (`ViewRegistry`) for Plone-Lite Folder Views and Item Views.
 * Supports persisted `_folder.json` / frontmatter `view:` selections and validated `?view=` previews.
 */

import type { ViewDefinition } from './types'

const folderViews = new Map<string, ViewDefinition>()
const itemViews = new Map<string, ViewDefinition>()

/**
 * Registers a reusable Folder or Item View in the global `ViewRegistry`.
 *
 * @param def - ViewDefinition to register
 */
export function registerView(def: ViewDefinition): void {
  const id = def.id.trim().toLowerCase()
  const normalized: ViewDefinition = { ...def, id }
  if (def.appliesTo === 'folder') {
    folderViews.set(id, normalized)
  } else {
    itemViews.set(id, normalized)
  }
}

/**
 * Looks up a registered Folder or Item View by ID.
 *
 * @param appliesTo - `'folder'` or `'item'`
 * @param id - View identifier
 * @returns ViewDefinition or null if unknown
 */
export function getView(appliesTo: 'folder' | 'item', id?: string | null): ViewDefinition | null {
  if (!id) {
    return null
  }
  const key = id.trim().toLowerCase()
  return (appliesTo === 'folder' ? folderViews.get(key) : itemViews.get(key)) ?? null
}

/**
 * Lists all registered views for `'folder'` or `'item'`, optionally filtered to `allowedIds`.
 *
 * @param appliesTo - `'folder'` or `'item'`
 * @param allowedIds - Optional allowlist of view IDs
 * @returns Array of ViewDefinition
 */
export function listViews(appliesTo: 'folder' | 'item', allowedIds?: string[]): ViewDefinition[] {
  const source = appliesTo === 'folder' ? folderViews : itemViews
  if (!allowedIds || allowedIds.length === 0) {
    return Array.from(source.values())
  }
  const out: ViewDefinition[] = []
  for (const rawId of allowedIds) {
    const found = source.get(rawId.trim().toLowerCase())
    if (found) {
      out.push(found)
    }
  }
  return out
}

/**
 * Resolves the effective View ID for a request, prioritizing a valid `?view=` query preview,
 * then the persisted view (in `_folder.json` or item frontmatter), and finally `fallbackView`.
 *
 * @param appliesTo - `'folder'` or `'item'`
 * @param options - Persisted view, optional query override, allowed views, and fallback
 * @returns Resolved ViewDefinition (guaranteed non-null when fallback is registered)
 */
export function resolveEffectiveView(
  appliesTo: 'folder' | 'item',
  options: {
    persistedView?: string | null
    queryView?: string | null
    allowedViews?: string[]
    fallbackView: string
  },
): ViewDefinition {
  const allowedSet =
    options.allowedViews && options.allowedViews.length > 0
      ? new Set(options.allowedViews.map((v) => v.trim().toLowerCase()))
      : null

  const tryCandidate = (candidate?: string | null): ViewDefinition | null => {
    if (!candidate) {
      return null
    }
    const key = candidate.trim().toLowerCase()
    if (allowedSet && !allowedSet.has(key)) {
      return null
    }
    return getView(appliesTo, key)
  }

  return (
    tryCandidate(options.queryView) ??
    tryCandidate(options.persistedView) ??
    getView(appliesTo, options.fallbackView) ??
    (appliesTo === 'folder' ? folderViews.get('list')! : itemViews.get('document')!)
  )
}

// ── Built-in Folder Views ──────────────────────────────────────────────────────

registerView({
  id: 'cards',
  label: 'Card View',
  description: 'Visual card grid with cover photos, summaries, and tags.',
  appliesTo: 'folder',
  template: 'content_browse_cards.pug',
})

registerView({
  id: 'list',
  label: 'List View',
  description: 'Compact directory table showing titles, summaries, statuses, and updated dates.',
  appliesTo: 'folder',
  template: 'content_browse_list.pug',
})

registerView({
  id: 'tree',
  label: 'Tree View',
  description: 'Recursive outline displaying nested sub-folders and child documents.',
  appliesTo: 'folder',
  template: 'content_browse_tree.pug',
})

registerView({
  id: 'journal',
  label: 'Journal Summary',
  description: 'Reverse-chronological journal stream with summaries and Year/Month archive.',
  appliesTo: 'folder',
  template: 'content_browse_journal.pug',
})

registerView({
  id: 'journal_full',
  label: 'Journal Full Entries',
  description: 'Reverse-chronological journal stream rendering full entry bodies inline.',
  appliesTo: 'folder',
  template: 'content_browse_journal.pug',
})

registerView({
  id: 'default_item',
  label: 'Default Item',
  description: 'Renders the folder default page inside the folder navigation shell.',
  appliesTo: 'folder',
  template: 'content_browse_tree.pug',
})

// ── Built-in Item Views ────────────────────────────────────────────────────────

registerView({
  id: 'document',
  label: 'Document View',
  description: 'Standard rich document view with metadata, body, gallery, and comments.',
  appliesTo: 'item',
  template: 'content_view_document.pug',
})

registerView({
  id: 'slideshow',
  label: 'Photo Slideshow',
  description: 'Photo-first slideshow gallery paired with story, summary, and comments.',
  appliesTo: 'item',
  template: 'content_view_slideshow.pug',
})

registerView({
  id: 'recipe',
  label: 'Recipe View',
  description: 'Scalable recipe view with ingredient inventory highlights and Made This.',
  appliesTo: 'item',
  template: 'view_recipe.pug',
})

registerView({
  id: 'procedure',
  label: 'Procedure View',
  description: 'SOP & Maintenance view with equipment metadata, safety callout, and steps.',
  appliesTo: 'item',
  template: 'content_view_procedure.pug',
})
