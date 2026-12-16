import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { runMigrations } from '@/database/migrations'
import { createInventoryItem, InventoryServiceError } from '@/modules/inventory/inventoryService'
import {
  applyLocationsMarkdownSync,
  deleteLocation,
  exportLocationsToMarkdown,
  listLocationsWithCounts,
  parseLocationsMarkdown,
  previewLocationsMarkdownSync,
  renameLocation,
} from '@/modules/inventory/locationService'
import { previewDynamicParItems } from '@/modules/tasks/checklistService'

function createTestDb(): Database {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON;')
  runMigrations(db)
  return db
}

const SAMPLE_OUTLINE = `# Kitchen
## syrup fridge
## two door fridge
## panini station
### panini fridge
### panini shelf
## bins
### white flour
### whole wheat flour
# Pantry
## Shelf 1
## Shelf 2
## Shell 3
## Bins
### Sugar
### Powder Sugar
### Other`

describe('Storage Location Manager: Markdown Outline & Visual Tree', () => {
  it('parses Markdown heading outlines and round-trips cleanly in physical walk order', () => {
    const db = createTestDb()
    const parsed = parseLocationsMarkdown(SAMPLE_OUTLINE)
    expect(parsed.length).toBe(17)
    expect(parsed[0]).toMatchObject({ name: 'Kitchen', depth: 1, locationType: 'room', fullPath: 'Kitchen' })
    expect(parsed[4]).toMatchObject({
      name: 'panini fridge',
      depth: 3,
      locationType: 'shelf',
      fullPath: 'Kitchen › panini station › panini fridge',
    })

    applyLocationsMarkdownSync(SAMPLE_OUTLINE, false, db)
    expect(exportLocationsToMarkdown(db)).toBe(SAMPLE_OUTLINE)

    // Pantry comes AFTER Kitchen in physical walk order even though 'Pantry' > 'Kitchen',
    // and reordering Pantry above Kitchen updates walk order cleanly
    const reordered = `# Pantry
## Shelf 1
# Kitchen
## syrup fridge`
    applyLocationsMarkdownSync(reordered, false, db)
    const tree = listLocationsWithCounts(db)
    expect(tree.map((l) => l.full_path)).toEqual([
      'Pantry',
      'Pantry › Shelf 1',
      'Kitchen',
      'Kitchen › syrup fridge',
    ])
  })

  it('preserves linked item IDs on reorder/casing changes and guards against unlinking in-use locations', () => {
    const db = createTestDb()
    applyLocationsMarkdownSync(SAMPLE_OUTLINE, false, db)
    const tree = listLocationsWithCounts(db)
    const shell3 = tree.find((l) => l.name === 'Shell 3')!
    const syrupFridge = tree.find((l) => l.name === 'syrup fridge')!

    const sugar = createInventoryItem(
      { name: 'Granulated Sugar', baseUnit: 'g', initialQty: 1000, locationId: shell3.id },
      null,
      db,
    )
    const syrup = createInventoryItem(
      { name: 'Vanilla Syrup', itemType: 'prepared', baseUnit: 'each', initialQty: 2, locationId: syrupFridge.id },
      null,
      db,
    )

    // Removing 'Shell 3' in Markdown is caught by preview and blocked with 409 unless confirmed
    const typoFixMd = SAMPLE_OUTLINE.replace('## Shell 3', '## Shelf 3')
    const preview = previewLocationsMarkdownSync(typoFixMd, db)
    expect(preview.removedInUse.length).toBe(1)
    expect(preview.removedInUse[0]!.fullPath).toBe('Pantry › Shell 3')
    expect(preview.removedInUse[0]!.itemCount).toBe(1)
    expect(() => applyLocationsMarkdownSync(typoFixMd, false, db)).toThrow(InventoryServiceError)

    // In-place rename in Visual Tree fixes the typo AND preserves item links & descendant paths!
    const renamedTree = renameLocation(shell3.id, 'Shelf 3', db)
    expect(renamedTree.find((l) => l.id === shell3.id)?.full_path).toBe('Pantry › Shelf 3')
    const sugarLoc = db
      .query<{ location_id: number | null }, [number]>('SELECT location_id FROM inventory_items WHERE id = ?')
      .get(sugar.id)
    expect(sugarLoc?.location_id).toBe(shell3.id)

    // Dynamic Par Checks follow physical walk order (Kitchen › syrup fridge before Pantry › Shelf 3)
    const walk = previewDynamicParItems(['prepared', 'ingredient'], null, undefined, db)
    expect(walk.items.map((i) => i.id)).toEqual([syrup.id, sugar.id])

    // Deleting an in-use location blocks without force, succeeds with force=true
    expect(() => deleteLocation(shell3.id, false, db)).toThrow(InventoryServiceError)
    deleteLocation(shell3.id, true, db)
    const afterForce = db
      .query<{ location_id: number | null }, [number]>('SELECT location_id FROM inventory_items WHERE id = ?')
      .get(sugar.id)
    expect(afterForce?.location_id).toBeNull()
  })
})
