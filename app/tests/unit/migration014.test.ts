import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { runMigrations } from '@/database/migrations'

/**
 * Migration 014 rebuilds `inventory_transactions`, drops `inventory_items.low_stock_threshold`
 * (migrating values into `inventory_par_levels`), and adds the Tasks module tables.
 * These tests seed a fixture DB at migration 013 and verify nothing is lost.
 */
describe('Migration 014: tasks, par levels, and production', () => {
  function seedAt013(): Database {
    const db = new Database(':memory:')
    db.run('PRAGMA foreign_keys = ON;')
    runMigrations(db, { upTo: '013_user_content_views.sql' })

    db.run(`INSERT INTO inventory_locations (id, name, location_type, full_path) VALUES (1, 'Walk-In', 'room', 'Walk-In')`)
    db.run(`INSERT INTO inventory_items (id, slug, name, item_type, base_unit, current_qty, low_stock_threshold, location_id)
            VALUES (1, 'vanilla-syrup', 'Vanilla Syrup', 'prepared', 'ml', 750, 2000, 1),
                   (2, 'flour', 'Flour', 'ingredient', 'g', 5000, NULL, NULL)`)
    db.run(`INSERT INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (1, 'vanilla syrup', 'Vanilla Syrup')`)
    db.run(`INSERT INTO inventory_unit_conversions (item_id, unit_name, to_base_factor) VALUES (1, 'bottle', 500)`)
    db.run(`INSERT INTO inventory_transactions (item_id, tx_type, delta_base_qty, resulting_qty, input_display, note)
            VALUES (1, 'count', 750, 750, '750 ml', 'Initial stock'),
                   (2, 'receive', 5000, 5000, '5 kg', ''),
                   (2, 'recipe_run', -200, 4800, '200 g', ''),
                   (2, 'undo', 200, 5000, '', '')`)
    return db
  }

  it('preserves inventory rows and migrates thresholds into default par levels', () => {
    const db = seedAt013()
    const applied = runMigrations(db)
    expect(applied).toEqual(['014_tasks_par_and_production.sql'])

    // Items, aliases, conversions untouched by the column drop
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM inventory_items').get()!.n).toBe(2)
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM inventory_aliases').get()!.n).toBe(1)
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM inventory_unit_conversions').get()!.n).toBe(1)

    // Threshold → default par (only non-null)
    const pars = db
      .query<{ item_id: number; weekday: number | null; par_qty: number }, []>(
        'SELECT item_id, weekday, par_qty FROM inventory_par_levels ORDER BY item_id',
      )
      .all()
    expect(pars).toEqual([{ item_id: 1, weekday: null, par_qty: 2000 }])

    // Column removed, production columns added
    const cols = db
      .query<{ name: string }, []>('PRAGMA table_info(inventory_items)')
      .all()
      .map((c) => c.name)
    expect(cols).not.toContain('low_stock_threshold')
    expect(cols).toContain('batch_yield_base_qty')
    expect(cols).toContain('batch_label')

    // FK integrity is clean after the rebuild
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('rebuilds inventory_transactions preserving history and accepting new tx types', () => {
    const db = seedAt013()
    runMigrations(db)

    const txs = db
      .query<{ id: number; tx_type: string; resulting_qty: number }, []>(
        'SELECT id, tx_type, resulting_qty FROM inventory_transactions ORDER BY id',
      )
      .all()
    expect(txs.map((t) => t.tx_type)).toEqual(['count', 'receive', 'recipe_run', 'undo'])
    expect(txs.map((t) => t.resulting_qty)).toEqual([750, 5000, 4800, 5000])

    db.run(`INSERT INTO inventory_transactions (item_id, tx_type, delta_base_qty, resulting_qty) VALUES (1, 'produce', 2000, 2750)`)
    db.run(`INSERT INTO inventory_transactions (item_id, tx_type, delta_base_qty, resulting_qty) VALUES (1, 'spot_count', -250, 2500)`)
    expect(() =>
      db.run(`INSERT INTO inventory_transactions (item_id, tx_type, delta_base_qty, resulting_qty) VALUES (1, 'bogus', 0, 0)`),
    ).toThrow()

    // Deleting an item still cascades to its transactions after the rename
    db.run('DELETE FROM inventory_items WHERE id = 1')
    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) n FROM inventory_transactions WHERE item_id = 1').get()!.n,
    ).toBe(0)
  })

  it('enforces one default par per item and seeds tasks permissions, reasons, and settings', () => {
    const db = seedAt013()
    runMigrations(db)

    expect(() => db.run('INSERT INTO inventory_par_levels (item_id, weekday, par_qty) VALUES (1, NULL, 5)')).toThrow()
    db.run('INSERT INTO inventory_par_levels (item_id, weekday, par_qty) VALUES (1, 6, 3000)')
    expect(() => db.run('INSERT INTO inventory_par_levels (item_id, weekday, par_qty) VALUES (1, 6, 1)')).toThrow()

    const writerPerms = db
      .query<{ key: string }, []>(
        `SELECT p.key FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
          WHERE r.name = 'Writer' AND p.key LIKE 'tasks:%' ORDER BY p.key`,
      )
      .all()
      .map((r) => r.key)
    expect(writerPerms).toEqual(['tasks:read', 'tasks:work'])

    const reasons = db.query<{ code: string }, []>('SELECT code FROM work_reasons ORDER BY sort_order').all()
    expect(reasons.map((r) => r.code)).toContain('equipment_down')

    const rollover = db
      .query<{ value: string }, []>(`SELECT value FROM system_settings WHERE key = 'tasks_day_rollover_hour'`)
      .get()
    expect(rollover?.value).toBe('4')
  })
})
