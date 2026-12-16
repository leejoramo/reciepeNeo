/**
 * @file Hierarchical Storage Location Manager supporting both a Visual Tree GUI and
 * a Markdown heading outline (`#` Room, `##` Unit, `###` Shelf, `####` Bin).
 *
 * Preserves existing location IDs & linked inventory items on path matches, updates physical
 * walk order (`sort_order`) for Dynamic Par Checks, and warns before unlinking in-use locations.
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'
import { formatMountainTimestamp } from '@/utils/timeZone'
import { InventoryServiceError } from './inventoryService'
import type { InventoryLocation, LocationType } from './types'

const DEPTH_TO_TYPE: Record<number, LocationType> = {
  1: 'room',
  2: 'unit',
  3: 'shelf',
  4: 'bin',
}

/** Parsed node produced by `parseLocationsMarkdown()`. */
export interface ParsedLocationNode {
  name: string
  depth: number
  locationType: LocationType
  parentPath: string | null
  fullPath: string
  normalizedPath: string
  sortOrder: number
}

/** Enriched location row with visual depth and linked item/template counts. */
export interface LocationTreeNode extends InventoryLocation {
  sort_order: number
  depth: number
  itemCount: number
  templateCount: number
}

/** Dry-run diff preview returned by `previewLocationsMarkdownSync()`. */
export interface LocationSyncPreview {
  added: string[]
  kept: string[]
  removedEmpty: Array<{ id: number; fullPath: string }>
  removedInUse: Array<{ id: number; fullPath: string; itemCount: number; templateCount: number }>
  totalInOutline: number
}

function normalizePathKey(fullPath: string): string {
  return fullPath
    .split('›')
    .map((s) => s.trim().toLowerCase())
    .join(' › ')
}

/**
 * Parses a Markdown heading outline (`#` through `####`) into an ordered list of
 * hierarchical storage locations. Blank lines and non-heading lines are ignored.
 *
 * @param markdown - Raw Markdown heading outline
 * @returns Ordered array of ParsedLocationNode entries
 */
export function parseLocationsMarkdown(markdown: string): ParsedLocationNode[] {
  const lines = markdown.split(/\r?\n/)
  const nodes: ParsedLocationNode[] = []
  const stack: Array<{ depth: number; fullPath: string }> = []
  const seen = new Set<string>()
  let order = 10

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      continue
    }
    const m = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (!m) {
      continue
    }
    const rawDepth = m[1]!.length
    const name = m[2]!.replace(/\s+#+\s*$/, '').trim()
    if (!name) {
      continue
    }

    // Pop stack until we find a parent strictly shallower than rawDepth
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= rawDepth) {
      stack.pop()
    }

    // Effective depth clamps cleanly if someone skips a level (e.g. ### directly under #)
    const effectiveDepth = Math.min(4, stack.length + 1)
    const parentPath = stack.length > 0 ? stack[stack.length - 1]!.fullPath : null
    const fullPath = parentPath ? `${parentPath} › ${name}` : name
    const normalizedPath = normalizePathKey(fullPath)

    if (seen.has(normalizedPath)) {
      throw new InventoryServiceError(
        400,
        `Duplicate location path "${fullPath}" in Markdown outline.`,
      )
    }
    seen.add(normalizedPath)

    nodes.push({
      name,
      depth: effectiveDepth,
      locationType: DEPTH_TO_TYPE[effectiveDepth] ?? 'bin',
      parentPath,
      fullPath,
      normalizedPath,
      sortOrder: order,
    })
    stack.push({ depth: rawDepth, fullPath })
    order += 10
  }

  return nodes
}

/**
 * Lists all storage locations in physical walk order (`sort_order ASC, full_path ASC`),
 * enriched with nesting depth and counts of assigned inventory items & checklist templates.
 *
 * @param db - Optional SQLite database
 * @returns Ordered array of LocationTreeNode entries
 */
export function listLocationsWithCounts(db: Database = getDatabase()): LocationTreeNode[] {
  const rows = db
    .query<
      InventoryLocation & { sort_order: number; item_count: number; template_count: number },
      []
    >(
      `SELECT l.*,
              (SELECT COUNT(*) FROM inventory_items i WHERE i.location_id = l.id AND i.is_active = 1) AS item_count,
              (SELECT COUNT(*) FROM checklist_templates t WHERE t.source_location_id = l.id) AS template_count
         FROM inventory_locations l
        ORDER BY l.sort_order ASC, lower(l.full_path) ASC`,
    )
    .all()

  const byId = new Map<number, typeof rows[number]>()
  const childrenByParent = new Map<number | null, Array<typeof rows[number]>>()
  for (const r of rows) {
    byId.set(r.id, r)
    const pid = r.parent_id && byId.has(r.parent_id) ? r.parent_id : r.parent_id
    const list = childrenByParent.get(pid ?? null) ?? []
    list.push(r)
    childrenByParent.set(pid ?? null, list)
  }

  // Emit in clean DFS tree order respecting sibling sort_order
  const result: LocationTreeNode[] = []
  const visited = new Set<number>()
  const visit = (parentId: number | null, depth: number) => {
    const kids = childrenByParent.get(parentId) ?? []
    kids.sort((a, b) => {
      if (a.sort_order !== b.sort_order) {
        return a.sort_order - b.sort_order
      }
      return a.full_path.localeCompare(b.full_path)
    })
    for (const k of kids) {
      if (visited.has(k.id)) {
        continue
      }
      visited.add(k.id)
      result.push({
        id: k.id,
        name: k.name,
        location_type: k.location_type,
        parent_id: k.parent_id,
        full_path: k.full_path,
        notes: k.notes,
        created_at: k.created_at,
        sort_order: k.sort_order,
        depth: Math.min(4, depth),
        itemCount: k.item_count,
        templateCount: k.template_count,
      })
      visit(k.id, depth + 1)
    }
  }
  visit(null, 1)

  // Safety net: append any orphaned nodes if parent_id pointed to a missing row
  for (const r of rows) {
    if (!visited.has(r.id)) {
      result.push({
        id: r.id,
        name: r.name,
        location_type: r.location_type,
        parent_id: r.parent_id,
        full_path: r.full_path,
        notes: r.notes,
        created_at: r.created_at,
        sort_order: r.sort_order,
        depth: 1,
        itemCount: r.item_count,
        templateCount: r.template_count,
      })
    }
  }

  return result
}

/**
 * Serializes all current storage locations into a clean `# / ## / ### / ####` Markdown outline
 * preserving the physical walk order.
 *
 * @param db - Optional SQLite database
 * @returns Markdown heading outline string
 */
export function exportLocationsToMarkdown(db: Database = getDatabase()): string {
  const tree = listLocationsWithCounts(db)
  return tree.map((node) => `${'#'.repeat(Math.max(1, Math.min(4, node.depth)))} ${node.name}`).join('\n')
}

/**
 * Computes a dry-run diff preview between a Markdown outline and the current `inventory_locations`
 * table, separating empty removals from removals that still have items or checklists assigned.
 *
 * @param markdown - Candidate Markdown heading outline
 * @param db - Optional SQLite database
 * @returns LocationSyncPreview diff summary
 */
export function previewLocationsMarkdownSync(
  markdown: string,
  db: Database = getDatabase(),
): LocationSyncPreview {
  const parsed = parseLocationsMarkdown(markdown)
  const existing = listLocationsWithCounts(db)
  const existingByNorm = new Map<string, LocationTreeNode>()
  for (const loc of existing) {
    existingByNorm.set(normalizePathKey(loc.full_path), loc)
  }

  const nextNormSet = new Set(parsed.map((p) => p.normalizedPath))
  const added: string[] = []
  const kept: string[] = []
  for (const node of parsed) {
    if (existingByNorm.has(node.normalizedPath)) {
      kept.push(node.fullPath)
    } else {
      added.push(node.fullPath)
    }
  }

  const removedEmpty: LocationSyncPreview['removedEmpty'] = []
  const removedInUse: LocationSyncPreview['removedInUse'] = []
  for (const loc of existing) {
    if (!nextNormSet.has(normalizePathKey(loc.full_path))) {
      if (loc.itemCount > 0 || loc.templateCount > 0) {
        removedInUse.push({
          id: loc.id,
          fullPath: loc.full_path,
          itemCount: loc.itemCount,
          templateCount: loc.templateCount,
        })
      } else {
        removedEmpty.push({ id: loc.id, fullPath: loc.full_path })
      }
    }
  }

  return {
    added,
    kept,
    removedEmpty,
    removedInUse,
    totalInOutline: parsed.length,
  }
}

/**
 * Applies a Markdown heading outline to `inventory_locations` atomically.
 * Matching paths keep their exact DB ID (zero broken links); removed in-use locations
 * throw HTTP 409 unless `confirmUnlink` is explicitly true.
 *
 * @param markdown - Markdown heading outline
 * @param confirmUnlink - When true, allows removing locations that currently have items/templates
 * @param db - Optional SQLite database
 * @returns `{ locations, preview }`
 */
export function applyLocationsMarkdownSync(
  markdown: string,
  confirmUnlink = false,
  db: Database = getDatabase(),
): { locations: LocationTreeNode[]; preview: LocationSyncPreview } {
  const parsed = parseLocationsMarkdown(markdown)
  const preview = previewLocationsMarkdownSync(markdown, db)

  if (preview.removedInUse.length > 0 && !confirmUnlink) {
    const names = preview.removedInUse
      .map((r) => `"${r.fullPath}" (${r.itemCount} items, ${r.templateCount} checklists)`)
      .join(', ')
    throw new InventoryServiceError(
      409,
      `Cannot remove in-use location(s) without confirmation: ${names}. Rename them in the Visual Tree to preserve links, or confirm to unassign.`,
    )
  }

  const existing = listLocationsWithCounts(db)
  const existingByNorm = new Map<string, LocationTreeNode>()
  for (const loc of existing) {
    existingByNorm.set(normalizePathKey(loc.full_path), loc)
  }

  const now = formatMountainTimestamp()
  db.transaction(() => {
    const idByNormPath = new Map<string, number>()

    // 1. Upsert in parent-before-child order so parent_id is always resolved
    for (const node of parsed) {
      const parentId = node.parentPath
        ? (idByNormPath.get(normalizePathKey(node.parentPath)) ?? null)
        : null
      const match = existingByNorm.get(node.normalizedPath)
      if (match) {
        db.query(
          `UPDATE inventory_locations
              SET name = ?, location_type = ?, parent_id = ?, full_path = ?, sort_order = ?
            WHERE id = ?`,
        ).run(node.name, node.locationType, parentId, node.fullPath, node.sortOrder, match.id)
        idByNormPath.set(node.normalizedPath, match.id)
      } else {
        const res = db
          .query(
            `INSERT INTO inventory_locations
              (name, location_type, parent_id, full_path, notes, sort_order, created_at)
             VALUES (?, ?, ?, ?, '', ?, ?)`,
          )
          .run(node.name, node.locationType, parentId, node.fullPath, node.sortOrder, now)
        idByNormPath.set(node.normalizedPath, Number(res.lastInsertRowid))
      }
    }

    // 2. Delete removed locations
    const toDelete = [...preview.removedEmpty, ...preview.removedInUse]
    for (const rem of toDelete) {
      db.query('DELETE FROM inventory_locations WHERE id = ?').run(rem.id)
    }
  })()

  return {
    locations: listLocationsWithCounts(db),
    preview,
  }
}

/**
 * Renames a storage location in-place and recursively updates `full_path` for all descendants,
 * preserving every linked inventory item and checklist template.
 *
 * @param id - Target `inventory_locations.id`
 * @param newName - New location display name
 * @param db - Optional SQLite database
 * @returns Updated full tree
 */
export function renameLocation(
  id: number,
  newName: string,
  db: Database = getDatabase(),
): LocationTreeNode[] {
  const cleanName = newName.trim()
  if (!cleanName) {
    throw new InventoryServiceError(400, 'Location name cannot be empty.')
  }
  const target = db
    .query<InventoryLocation, [number]>('SELECT * FROM inventory_locations WHERE id = ?')
    .get(id)
  if (!target) {
    throw new InventoryServiceError(404, 'Location not found.')
  }

  const all = db
    .query<InventoryLocation, []>('SELECT * FROM inventory_locations')
    .all()
  const byId = new Map<number, InventoryLocation>()
  const childrenByParent = new Map<number, InventoryLocation[]>()
  for (const loc of all) {
    byId.set(loc.id, loc)
    if (loc.parent_id !== null) {
      const list = childrenByParent.get(loc.parent_id) ?? []
      list.push(loc)
      childrenByParent.set(loc.parent_id, list)
    }
  }

  const parentPath = target.parent_id ? (byId.get(target.parent_id)?.full_path ?? null) : null
  const nextRootPath = parentPath ? `${parentPath} › ${cleanName}` : cleanName

  db.transaction(() => {
    db.query('UPDATE inventory_locations SET name = ?, full_path = ? WHERE id = ?').run(
      cleanName,
      nextRootPath,
      id,
    )
    const updateDescendants = (parentId: number, currentParentPath: string) => {
      for (const child of childrenByParent.get(parentId) ?? []) {
        const nextPath = `${currentParentPath} › ${child.name}`
        db.query('UPDATE inventory_locations SET full_path = ? WHERE id = ?').run(nextPath, child.id)
        updateDescendants(child.id, nextPath)
      }
    }
    updateDescendants(id, nextRootPath)
  })()

  return listLocationsWithCounts(db)
}

/**
 * Persists a new physical walk order (`sort_order`) for storage locations.
 *
 * @param orderedIds - Location IDs in desired walk order
 * @param db - Optional SQLite database
 */
export function reorderLocations(orderedIds: number[], db: Database = getDatabase()): void {
  db.transaction(() => {
    const stmt = db.query('UPDATE inventory_locations SET sort_order = ? WHERE id = ?')
    orderedIds.forEach((id, idx) => {
      if (Number.isInteger(id) && id > 0) {
        stmt.run((idx + 1) * 10, id)
      }
    })
  })()
}

/**
 * Deletes a storage location (and any child locations beneath it). Blocks with HTTP 409 if
 * the location or its children currently have items or checklists assigned unless `force = true`.
 *
 * @param id - Target `inventory_locations.id`
 * @param force - When true, allows deletion and unassigns affected items/checklists
 * @param db - Optional SQLite database
 */
export function deleteLocation(
  id: number,
  force = false,
  db: Database = getDatabase(),
): void {
  const existing = db
    .query<InventoryLocation, [number]>('SELECT * FROM inventory_locations WHERE id = ?')
    .get(id)
  if (!existing) {
    throw new InventoryServiceError(404, 'Location not found.')
  }

  // Collect this location and all descendants
  const all = db
    .query<{ id: number; parent_id: number | null }, []>(
      'SELECT id, parent_id FROM inventory_locations',
    )
    .all()
  const childrenByParent = new Map<number, number[]>()
  for (const loc of all) {
    if (loc.parent_id !== null) {
      const list = childrenByParent.get(loc.parent_id) ?? []
      list.push(loc.id)
      childrenByParent.set(loc.parent_id, list)
    }
  }
  const toDelete = new Set<number>([id])
  const queue = [id]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const c of childrenByParent.get(cur) ?? []) {
      if (!toDelete.has(c)) {
        toDelete.add(c)
        queue.push(c)
      }
    }
  }
  const ids = Array.from(toDelete)
  const placeholders = ids.map(() => '?').join(', ')

  if (!force) {
    const itemCnt = db
      .query<{ n: number }, number[]>(
        `SELECT COUNT(*) AS n FROM inventory_items WHERE location_id IN (${placeholders}) AND is_active = 1`,
      )
      .get(...ids)!.n
    const tplCnt = db
      .query<{ n: number }, number[]>(
        `SELECT COUNT(*) AS n FROM checklist_templates WHERE source_location_id IN (${placeholders})`,
      )
      .get(...ids)!.n
    if (itemCnt > 0 || tplCnt > 0) {
      throw new InventoryServiceError(
        409,
        `"${existing.full_path}" (or its sub-locations) currently has ${itemCnt} item(s) and ${tplCnt} checklist(s). Confirm deletion to unassign them.`,
      )
    }
  }

  db.transaction(() => {
    db.query(`DELETE FROM inventory_locations WHERE id IN (${placeholders})`).run(...ids)
  })()
}
