import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { runMigrations } from '@/database/migrations'
import type { AuthUser, Permission } from '@/guards/auth'
import {
  adjustInventoryStock,
  computeInventorySetupIssues,
  createInventoryItem,
  createLocation,
  formatPrimaryAndSecondaryQty,
  getInventoryItemBySlug,
  getParLevel,
  getProducedItemPreviewForRecipe,
  listAllInventoryTags,
  listInventoryItems,
  logProduction,
  logRecipeProduction,
  resolvePrimaryDisplayUnit,
  setInventoryItemTags,
  setParLevels,
  syncPreparedItemForRecipe,
  unlinkPreparedItemFromRecipe,
  updateInventoryItem,
  upsertUnitConversion,
} from '@/modules/inventory/inventoryService'
import {
  createChecklistTemplate,
  ensureRunsForBusinessDate,
  getOverrideInsights,
  getShiftHandoffSummary,
  parseBulkStepsText,
  previewDynamicParItems,
  startOnDemandChecklist,
} from '@/modules/tasks/checklistService'
import { computePrepSuggestion, resolveFriendlyCountUnit } from '@/modules/tasks/parMath'
import { TasksServiceError } from '@/modules/tasks/types'
import {
  createWorkItem,
  getTasksBadgeCount,
  getTodayPayload,
  resolveCarryoverPrep,
  setWorkItemClaim,
  setWorkItemState,
} from '@/modules/tasks/workItemService'
import { addBusinessDays, getBusinessDate, getBusinessWeekday } from '@/utils/businessDay'

function createTestDb(): Database {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON;')
  runMigrations(db)
  db.run(
    `INSERT INTO users (id, username, email, display_name) VALUES
       (1, 'alice', 'alice@test.local', 'Alice Baker'),
       (2, 'bob', 'bob@test.local', 'Bob Chef')`,
  )
  return db
}

describe('Tasks Core: Business Day, Par Math, Rollover, State Engine, and Production Loop', () => {
  it('computes kitchen business dates around the 4am Mountain Time rollover and DST', () => {
    // 2026-12-15 03:59 MST (UTC-7 = 10:59Z) -> belongs to 2026-12-14
    expect(getBusinessDate(new Date('2026-12-15T10:59:00Z'), 4)).toBe('2026-12-14')
    // 2026-12-15 04:00 MST (UTC-7 = 11:00Z) -> belongs to 2026-12-15
    expect(getBusinessDate(new Date('2026-12-15T11:00:00Z'), 4)).toBe('2026-12-15')
    // Summer MDT (UTC-6): 2026-07-04 03:30 MDT (09:30Z) -> 2026-07-03
    expect(getBusinessDate(new Date('2026-07-04T09:30:00Z'), 4)).toBe('2026-07-03')
    expect(getBusinessDate(new Date('2026-07-04T10:00:00Z'), 4)).toBe('2026-07-04')
    // Weekday of 2026-12-15 (Tuesday) is 2
    expect(getBusinessWeekday('2026-12-15')).toBe(2)
    expect(addBusinessDays('2026-12-15', -1)).toBe('2026-12-14')
  })

  it('resolves friendly count units and computes half-batch prep suggestions', () => {
    // Raw ml with no default_count_unit -> hidden count box (null)
    expect(resolveFriendlyCountUnit('ml', null, [])).toBeNull()
    // Base unit 'each' -> always friendly
    expect(resolveFriendlyCountUnit('each', null, [])).toEqual({
      unitName: 'each',
      toBaseFactor: 1,
    })
    // Custom bottle conversion
    const friendly = resolveFriendlyCountUnit('ml', 'bottle', [
      { id: 1, item_id: 1, unit_name: 'bottle', to_base_factor: 500, display_amount: '500 ml', notes: '' },
    ])
    expect(friendly).toEqual({ unitName: 'bottle', toBaseFactor: 500 })

    // Par 4 bottles (2000 ml), have 1 bottle (500 ml), yield 4 bottles (2000 ml) -> shortfall 1500 -> 0.75 -> rounds up to 1 batch
    const s1 = computePrepSuggestion(500, 2000, 2000, 'ml', friendly)
    expect(s1.shortfallBaseQty).toBe(1500)
    expect(s1.shortfallDisplay).toBe('3 bottle')
    expect(s1.suggestedBatches).toBe(1)

    // Par 4 bottles, have 3 bottles -> shortfall 500 -> 0.25 -> rounds up to 0.5 batch
    const s2 = computePrepSuggestion(1500, 2000, 2000, 'ml', friendly)
    expect(s2.suggestedBatches).toBe(0.5)

    // At/above par -> getting ahead suggests 1 batch
    const s3 = computePrepSuggestion(2000, 2000, 2000, 'ml', friendly)
    expect(s3.shortfallDisplay).toBeNull()
    expect(s3.suggestedBatches).toBe(1)
  })

  it('parses bulk-paste step lists cleanly', () => {
    const steps = parseBulkStepsText(`
      - [ ] Turn on espresso machine
      2. Check walk-in temps
      * Wipe counters

      Restock napkins
    `)
    expect(steps).toEqual([
      'Turn on espresso machine',
      'Check walk-in temps',
      'Wipe counters',
      'Restock napkins',
    ])
  })

  it('spawns daily, weekly, and dynamic location-tree Par Check runs idempotently', () => {
    const db = createTestDb()
    const walkIn = createLocation({ name: 'Walk-In', locationType: 'room' }, db)
    const shelf = createLocation({ name: 'Syrup Shelf', locationType: 'shelf', parentId: walkIn.id }, db)

    const syrup = createInventoryItem(
      {
        name: 'Vanilla Syrup',
        itemType: 'prepared',
        baseUnit: 'ml',
        initialQty: 500,
        parQty: 2000,
        locationId: shelf.id,
        sourceRecipeId: 'syrups/vanilla-syrup',
        batchYieldBaseQty: 2000,
        batchLabel: '1 batch = 4 bottles',
      },
      1,
      db,
    )
    upsertUnitConversion(syrup.id, 'bottle', 500, '', db)
    db.query("UPDATE inventory_items SET default_count_unit = 'bottle' WHERE id = ?").run(syrup.id)

    // Saturday override par = 3000 ml (6 bottles)
    setParLevels(syrup.id, undefined, { 6: 3000 }, db)
    expect(getParLevel(syrup.id, '2026-12-15', db)).toBe(2000) // Tuesday
    expect(getParLevel(syrup.id, '2026-12-19', db)).toBe(3000) // Saturday

    createChecklistTemplate(
      {
        title: 'Opening',
        category: 'shift',
        shiftWindow: 'opening',
        scheduleType: 'daily',
        items: [{ title: 'Unlock doors' }, { title: 'Turn on ovens' }],
      },
      1,
      db,
    )
    createChecklistTemplate(
      {
        title: 'Walk-In Par Check',
        category: 'inventory',
        shiftWindow: 'opening',
        scheduleType: 'weekly',
        scheduleDays: [2], // Tuesday only
        sourceMode: 'inventory_par',
        sourceLocationId: walkIn.id, // parent room includes child shelf!
        sourceItemTypes: ['prepared'],
      },
      1,
      db,
    )
    const onDemand = createChecklistTemplate(
      {
        title: 'Spill Cleanup',
        category: 'maintenance',
        scheduleType: 'on_demand',
        staffCanStart: true,
        items: [{ title: 'Put out wet floor sign' }],
      },
      1,
      db,
    )

    // Tuesday spawns Opening + Walk-In Par Check (not on-demand)
    expect(ensureRunsForBusinessDate('2026-12-15', db)).toBe(2)
    // Idempotent second call spawns 0
    expect(ensureRunsForBusinessDate('2026-12-15', db)).toBe(0)
    // Wednesday spawns only Opening (weekly Tuesday check skipped)
    expect(ensureRunsForBusinessDate('2026-12-16', db)).toBe(1)

    // Writer can start on-demand template with staffCanStart=true
    const runId = startOnDemandChecklist(onDemand.id, 1, false, db)
    expect(runId).toBeGreaterThan(0)
  })

  it('runs the full Par Check -> Prep Spawn -> Duplicate Protection -> Production Stock Loop -> Undo', () => {
    const db = createTestDb()
    const syrup = createInventoryItem(
      {
        name: 'Vanilla Syrup',
        itemType: 'prepared',
        baseUnit: 'ml',
        initialQty: 500,
        parQty: 2000,
        sourceRecipeId: 'syrups/vanilla-syrup',
        batchYieldBaseQty: 2000,
        batchLabel: '1 batch = 4 bottles',
      },
      1,
      db,
    )
    upsertUnitConversion(syrup.id, 'bottle', 500, '', db)
    db.query("UPDATE inventory_items SET default_count_unit = 'bottle' WHERE id = ?").run(syrup.id)

    createChecklistTemplate(
      {
        title: 'Morning Par',
        category: 'inventory',
        shiftWindow: 'opening',
        scheduleType: 'daily',
        sourceMode: 'inventory_par',
        sourceItemTypes: ['prepared'],
      },
      1,
      db,
    )

    const today = getTodayPayload(
      { id: 1, username: 'alice', email: 'a@t', displayName: 'Alice', groups: [], roles: ['Writer'], permissions: new Set() },
      false,
      db,
    )
    expect(today.runs.length).toBe(1)
    const parItem = today.runs[0]!.items[0]!
    expect(parItem.kind).toBe('par_check')
    expect(parItem.parContext?.isBelowPar).toBe(true)

    // 1. Submit par check: spot count 1 bottle + Add to Prep (1 batch)
    const res1 = setWorkItemState(
      parItem.id,
      { state: 'prep_added', version: parItem.version, spotCount: 1, batches: 1 },
      1,
      db,
    )
    expect(res1.item.state).toBe('prep_added')
    expect(res1.spawnedItem).not.toBeNull()
    expect(res1.spawnedItem!.kind).toBe('prep')
    expect(res1.spawnedItem!.link_type).toBe('recipe')
    expect(res1.spawnedItem!.link_target).toBe('/recipes/syrups/vanilla-syrup')

    // Spot count logged as 'spot_count' transaction
    const detailAfterCount = getInventoryItemBySlug('vanilla-syrup', db)!
    expect(detailAfterCount.recentTransactions[0]?.tx_type).toBe('spot_count')

    // 2. Duplicate protection: another par check for same item doesn't create a duplicate
    const secondRunItem = createWorkItem(
      { title: 'Vanilla Syrup', kind: 'par_check', runId: today.runs[0]!.id, inventoryItemId: syrup.id },
      1,
      false,
      db,
    )
    const dupRes = setWorkItemState(
      secondRunItem.id,
      { state: 'prep_added', version: secondRunItem.version, batches: 1 },
      1,
      db,
    )
    expect(dupRes.spawnedItem).toBeNull()
    expect(dupRes.duplicatePrep?.id).toBe(res1.spawnedItem!.id)

    // 3. Complete the prep task and add 4 bottles (2000 ml) to stock -> closes loop!
    const doneRes = setWorkItemState(
      res1.spawnedItem!.id,
      { state: 'done', version: res1.spawnedItem!.version, producedQty: 4 },
      2,
      db,
    )
    expect(doneRes.item.state).toBe('done')
    expect(doneRes.producedTxId).not.toBeNull()

    const detailAfterProd = getInventoryItemBySlug('vanilla-syrup', db)!
    expect(detailAfterProd.item.current_qty).toBe(2500) // 500 + 2000
    expect(detailAfterProd.item.status).toBe('ok')
    expect(detailAfterProd.recentTransactions[0]?.tx_type).toBe('produce')
  })

  it('enforces optimistic concurrency 409 conflicts, skips, handoff notes, carryover, and badge scope', () => {
    const db = createTestDb()
    const closing = createChecklistTemplate(
      {
        title: 'Closing',
        category: 'shift',
        shiftWindow: 'closing',
        scheduleType: 'daily',
        items: [{ title: 'Clean fryer' }, { title: 'Lock back door' }],
      },
      1,
      db,
    )

    const today = getTodayPayload(null, true, db)
    const prevDate = addBusinessDays(today.businessDate, -1)
    ensureRunsForBusinessDate(prevDate, db)
    const prevRunItems = db
      .query<{ id: number; version: number }, [string, number]>(
        `SELECT w.id, w.version FROM work_items w
           JOIN checklist_runs r ON r.id = w.run_id
          WHERE r.business_date = ? AND r.template_id = ?
          ORDER BY w.sort_order ASC`,
      )
      .all(prevDate, closing.id)

    // Skip fryer with equipment_down, leave back door open -> shows in today's handoff!
    setWorkItemState(
      prevRunItems[0]!.id,
      { state: 'skipped', version: prevRunItems[0]!.version, reasonCode: 'equipment_down' },
      1,
      db,
    )

    const handoff = getShiftHandoffSummary(today.businessDate, db)
    expect(handoff).not.toBeNull()
    expect(handoff!.skippedItems.length).toBe(1)
    expect(handoff!.skippedItems[0]!.reasonLabel).toBe('Equipment down')
    expect(handoff!.missedItems.length).toBe(1)
    expect(handoff!.missedItems[0]!.title).toBe('Lock back door')

    // Override insights surface equipment_down
    const insights = getOverrideInsights(7, db)
    expect(insights[0]?.reasonCode).toBe('equipment_down')

    // Optimistic version conflict: Alice completes task, Bob tries with stale version 1 -> 409
    const task = createWorkItem({ title: 'Wipe shelves' }, 1, false, db)
    setWorkItemState(task.id, { state: 'done', version: 1 }, 1, db)
    expect(() => setWorkItemState(task.id, { state: 'skipped', version: 1 }, 2, db)).toThrow(
      TasksServiceError,
    )
    // Idempotent repeat of exact same state succeeds without error
    const repeat = setWorkItemState(task.id, { state: 'done', version: 1 }, 2, db)
    expect(repeat.item.state).toBe('done')

    // Badge counts ONLY assigned/claimed open items (not unassigned checklists or open pool)
    const alice: AuthUser = {
      id: 1,
      username: 'alice',
      email: 'a@t',
      displayName: 'Alice',
      groups: [],
      roles: ['Writer'],
      permissions: new Set<Permission>(),
    }
    expect(getTasksBadgeCount(alice, db)).toBe(0)
    const openTask = createWorkItem({ title: 'Restock lids' }, 2, false, db)
    expect(getTasksBadgeCount(alice, db)).toBe(0)
    setWorkItemClaim(openTask.id, true, 1, false, db)
    expect(getTasksBadgeCount(alice, db)).toBe(1)

    // Carryover prep: Keep vs Drop
    const oldPrep = createWorkItem({ title: 'Make Brioche', kind: 'prep' }, 1, false, db)
    db.query('UPDATE work_items SET business_date = ? WHERE id = ?').run(prevDate, oldPrep.id)
    const kept = resolveCarryoverPrep(oldPrep.id, 'keep', 1, db)
    expect(kept.business_date).toBe(today.businessDate)
    expect(kept.state).toBe('open')

    const oldPrep2 = createWorkItem({ title: 'Make Jam', kind: 'prep' }, 1, false, db)
    db.query('UPDATE work_items SET business_date = ? WHERE id = ?').run(prevDate, oldPrep2.id)
    const dropped = resolveCarryoverPrep(oldPrep2.id, 'drop', 1, db)
    expect(dropped.state).toBe('dismissed')
    expect(dropped.reason_code).toBe('not_needed')
  })

  it('logs production atomically inside logRecipeProduction (Made This)', () => {
    const db = createTestDb()
    const sugar = createInventoryItem({ name: 'Sugar', baseUnit: 'g', initialQty: 2000 }, 1, db)
    const syrup = createInventoryItem(
      {
        name: 'Simple Syrup',
        itemType: 'prepared',
        baseUnit: 'ml',
        initialQty: 0,
        parQty: 1000,
        sourceRecipeId: 'syrups/simple',
        batchYieldBaseQty: 1000,
      },
      1,
      db,
    )
    const res = logRecipeProduction(
      'syrups/simple',
      1,
      [{ itemId: sugar.id, deductBaseQty: 500 }],
      1,
      'Morning batch',
      db,
      { itemId: syrup.id, addBaseQty: 1000, inputDisplay: '+2 bottles' },
    )
    expect(res.deductedCount).toBe(1)
    expect(res.producedTxId).not.toBeNull()
    expect(res.transactionIds.length).toBe(2)

    expect(getInventoryItemBySlug('sugar', db)!.item.current_qty).toBe(1500)
    expect(getInventoryItemBySlug('simple-syrup', db)!.item.current_qty).toBe(1000)

    // Direct logProduction also works standalone
    const extra = logProduction(syrup.id, 500, { actorUserId: 1 }, db)
    expect(extra.item.current_qty).toBe(1500)
    expect(extra.transaction.tx_type).toBe('produce')

    // syncPreparedItemForRecipe derives count unit, 1x batch yield, and conversion from Servings / Yield
    const synced = syncPreparedItemForRecipe(
      {
        recipeId: 'syrups/vanilla-syrup',
        recipeTitle: 'Vanilla Syrup',
        servingsText: '4 bottles',
        parCount: 6,
        unitSizeExpression: '500 ml',
      },
      1,
      db,
    )
    expect(synced.item_type).toBe('prepared')
    expect(synced.base_unit).toBe('ml')
    expect(synced.default_count_unit).toBe('bottle')
    expect(synced.source_recipe_id).toBe('syrups/vanilla-syrup')
    expect(synced.par_qty).toBe(3000) // 6 bottles * 500 ml
    expect(synced.batch_yield_base_qty).toBe(2000) // 4 bottles * 500 ml
    expect(synced.batch_label).toBe('1 batch = 4 bottles (500 ml each)')

    // Made This preview speaks in friendly bottles (4 bottle at 1x, 8 bottle at 2x)
    const preview2x = getProducedItemPreviewForRecipe('syrups/vanilla-syrup', 2, db)!
    expect(preview2x.friendlyUnitName).toBe('bottle')
    expect(preview2x.suggestedAddInFriendlyUnit).toBe(8)
    expect(preview2x.parInFriendlyUnit).toBe(6)

    // Without size-per-unit, tracks cleanly in countable containers (e.g. "3 ninth pans")
    const pans = syncPreparedItemForRecipe(
      {
        recipeId: 'sauces/pesto',
        recipeTitle: 'House Pesto',
        servingsText: '3 ninth pans',
        parCount: 4,
      },
      1,
      db,
    )
    expect(pans.base_unit).toBe('each')
    expect(pans.default_count_unit).toBe('ninth pan')
    expect(pans.batch_yield_base_qty).toBe(3)
    expect(pans.par_qty).toBe(4)
    expect(pans.batch_label).toBe('1 batch = 3 ninth pans')

    // Updating on recipe rename keeps the same prepared item linked to the new recipe ID
    const moved = syncPreparedItemForRecipe(
      {
        recipeId: 'sauces/vanilla-syrup',
        previousRecipeId: 'syrups/vanilla-syrup',
        recipeTitle: 'Vanilla Syrup',
        servingsText: '4 bottles',
        unitSizeExpression: '750 ml',
      },
      1,
      db,
    )
    expect(moved.id).toBe(synced.id)
    expect(moved.source_recipe_id).toBe('sauces/vanilla-syrup')
    expect(moved.batch_yield_base_qty).toBe(3000) // 4 * 750 ml

    // Primary display unit & secondary base hint
    const detail = getInventoryItemBySlug('vanilla-syrup', db)!
    const primary = resolvePrimaryDisplayUnit(detail.item, detail.conversions)
    expect(primary.unitName).toBe('bottle')
    expect(primary.toBaseFactor).toBe(750)
    expect(formatPrimaryAndSecondaryQty(3000, 'ml', primary)).toEqual({
      primary: '4 bottle',
      secondary: '3 L',
    })

    // Prepared Quick Stock '+' logs 'produce' and does NOT auto-learn default_receive_qty
    const adj = adjustInventoryStock('vanilla-syrup', { mode: 'add', qty: 2, unit: 'bottle' }, 1, db)
    expect(adj.transaction.tx_type).toBe('produce')
    expect(adj.item.default_receive_qty).toBeNull()
    expect(adj.item.current_qty).toBe(1500)

    // Primary-unit updateInventoryItem converts Par + Batch Yield + Container Size & auto-generates batch_label
    const updated = updateInventoryItem(
      'vanilla-syrup',
      {
        itemType: 'prepared',
        defaultCountUnit: 'bottle',
        unitFactor: 750,
        containerSizeExpression: '500 ml',
        parQty: 6,
        weekdayPars: { 6: 8 },
        batchYieldBaseQty: 4,
      },
      db,
    )
    expect(updated.par_qty).toBe(3000) // 6 * 500 ml
    expect(getParLevel(updated.id, '2026-12-19', db)).toBe(4000) // Saturday 8 * 500 ml
    expect(updated.batch_yield_base_qty).toBe(2000) // 4 * 500 ml
    expect(updated.batch_label).toBe('1 batch = 4 bottle (500 ml each)')

    // Unlinking clears source_recipe_id while preserving stock & item
    expect(unlinkPreparedItemFromRecipe('sauces/vanilla-syrup', db)).toBe(1)
    const afterUnlink = getInventoryItemBySlug('vanilla-syrup', db)!
    expect(afterUnlink.item.source_recipe_id).toBeNull()
    expect(afterUnlink.item.current_qty).toBe(1500)

    // Dynamic par preview & Inventory 'Needs Setup' filter both flag unconfigured items
    const rawCream = createInventoryItem({ name: 'Raw Cream', itemType: 'ingredient', baseUnit: 'ml', initialQty: 500 }, 1, db)
    const dynPreview = previewDynamicParItems(['ingredient'], null, undefined, db)
    expect(dynPreview.missingCountUnitCount).toBeGreaterThanOrEqual(1)
    const issues = computeInventorySetupIssues(rawCream, rawCream.par_qty, [])
    expect(issues.map((i) => i.code)).toEqual(['missing_count_unit', 'missing_par'])
    const needsSetupList = listInventoryItems({ stockFilter: 'setup' }, db)
    expect(needsSetupList.some((i) => i.slug === 'raw-cream')).toBe(true)
  })

  it('supports inventory #tags, multi-axis dynamic checklists (room-by-room walk order), and cross-checklist Checked Earlier Today awareness', () => {
    const db = createTestDb()
    const dryStorage = createLocation({ name: 'Dry Storage', locationType: 'room' }, db)
    const walkIn = createLocation({ name: 'Walk-In Cooler', locationType: 'room' }, db)

    const beans = createInventoryItem(
      { name: 'Espresso Beans', itemType: 'ingredient', baseUnit: 'each', initialQty: 3, parQty: 5, locationId: dryStorage.id },
      1,
      db,
    )
    const syrup = createInventoryItem(
      {
        name: 'Vanilla Syrup',
        itemType: 'prepared',
        baseUnit: 'each',
        initialQty: 1,
        parQty: 4,
        locationId: walkIn.id,
        sourceRecipeId: 'syrups/vanilla-syrup',
      },
      1,
      db,
    )
    setInventoryItemTags(beans.id, ['coffee-bar', 'daily-essentials'], db)
    setInventoryItemTags(syrup.id, ['coffee-bar', 'syrups'], db)
    expect(listAllInventoryTags(db)).toEqual(['coffee-bar', 'daily-essentials', 'syrups'])

    // Multi-axis filter by #coffee-bar pulls across Dry Storage + Walk-In, sorted room-by-room
    const coffeePreview = previewDynamicParItems([], null, undefined, db, { tags: ['coffee-bar'] })
    expect(coffeePreview.items.map((i) => i.name)).toEqual(['Espresso Beans', 'Vanilla Syrup'])
    expect(coffeePreview.items.map((i) => i.location_path)).toEqual(['Dry Storage', 'Walk-In Cooler'])

    // Recipe category filter pulls only 'syrups/*' prepared items
    const syrupCatPreview = previewDynamicParItems([], null, undefined, db, {
      recipeCategories: ['syrups'],
    })
    expect(syrupCatPreview.items.map((i) => i.name)).toEqual(['Vanilla Syrup'])

    // Overlapping checklists: Vanilla Syrup is in BOTH Coffee Bar (#coffee-bar) and Walk-In Check
    createChecklistTemplate(
      {
        title: 'Coffee Bar Check',
        category: 'inventory',
        shiftWindow: 'opening',
        scheduleType: 'daily',
        sourceMode: 'inventory_par',
        sourceTags: ['coffee-bar'],
      },
      1,
      db,
    )
    createChecklistTemplate(
      {
        title: 'Walk-In Check',
        category: 'inventory',
        shiftWindow: 'mid_shift',
        scheduleType: 'daily',
        sourceMode: 'inventory_par',
        sourceLocationId: walkIn.id,
      },
      1,
      db,
    )

    const alice: AuthUser = {
      id: 1,
      username: 'alice',
      email: 'a@t',
      displayName: 'Alice',
      groups: [],
      roles: ['Writer'],
      permissions: new Set<Permission>(),
    }
    const today1 = getTodayPayload(alice, false, db)
    expect(today1.runs.length).toBe(2)
    const coffeeSyrup = today1.runs[0]!.items.find((i) => i.inventory_item_id === syrup.id)!
    // Check off Vanilla Syrup in Coffee Bar Check
    setWorkItemState(coffeeSyrup.id, { state: 'good', version: coffeeSyrup.version }, 1, db)

    // In Walk-In Check, Vanilla Syrup is still open but now shows checkedEarlierToday!
    const today2 = getTodayPayload(alice, false, db)
    const walkInSyrup = today2.runs[1]!.items.find((i) => i.inventory_item_id === syrup.id)!
    expect(walkInSyrup.state).toBe('open')
    expect(walkInSyrup.parContext?.checkedEarlierToday).not.toBeNull()
    expect(walkInSyrup.parContext?.checkedEarlierToday?.actorName).toBe('@alice')
    expect(walkInSyrup.parContext?.checkedEarlierToday?.outcomeLabel).toBe('Good')
  })
})
