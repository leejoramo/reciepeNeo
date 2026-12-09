import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUser, grantRole } from '@/auth/rbacService'
import { closeDatabase } from '@/database/sqlite'
import { generateCsrfToken } from '@/guards/csrf'
import { invalidateRecipeCache } from '@/modules/recipes/storage'
import { createApp } from '@/server'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-inventory-int-'))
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
  const dir = path.join(tmpDir, 'breakfast', 'pancakes')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'pancakes.md'),
    [
      '---',
      'status: Published',
      'author: superadmin',
      '---',
      '# Pancakes',
      '',
      '## Description',
      'Fluffy pancakes.',
      '',
      '## Ingredients',
      '',
      '- *200g* flour',
      '- *200g* soured cream (Schmand)',
      '- *2 large* eggs',
      '- *40g* raisins (optional)',
      '- ## Topping:',
      '- Or you can use the jam of your choice!',
      '',
      '## Instructions',
      '1. Mix and cook.',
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
    displayName: 'Sarah Reader',
    password: 'ReaderPassword123!',
  })
  grantRole('user', reader.id, 'Reader', '/')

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

describe('Integration: Inventory API, Unmatched Inbox, 1-Click Fix, and Made This Production', () => {
  let flourItemId = 0

  it('creates items, adds pack conversion, adjusts stock with natural units, and enforces RBAC', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const createRes = await app.handle(
      new Request('http://localhost/api/inventory/items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          name: 'Flour',
          baseUnit: 'g',
          initialQty: 1000,
          lowStockThreshold: 500,
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as { item: { id: number; slug: string; formattedQty: string } }
    flourItemId = created.item.id
    expect(created.item.slug).toBe('flour')
    expect(created.item.formattedQty).toBe('1 kg')

    // Create a Volume item using natural unit expressions (`1 gal` and `1 qt`)
    const milkRes = await app.handle(
      new Request('http://localhost/api/inventory/items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          name: 'Milk',
          baseUnit: 'ml',
          initialQtyExpression: '1 gal',
          lowStockExpression: '1 qt',
        }),
      }),
    )
    expect(milkRes.status).toBe(201)
    const milkData = (await milkRes.json()) as {
      item: { current_qty: number; low_stock_threshold: number; formattedQty: string }
    }
    expect(milkData.item.current_qty).toBeCloseTo(3785.412, 2)
    expect(milkData.item.low_stock_threshold).toBeCloseTo(946.353, 2)
    expect(milkData.item.formattedQty).toBe('3.79 L')

    // Add custom pack conversion: 1 bag = 2000 g
    const convRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour/conversions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ unitName: 'bags', toBaseFactor: 2000 }),
      }),
    )
    expect(convRes.status).toBe(200)

    // Add +2 bags -> 1000 + 4000 = 5000 g (5 kg)
    const adjRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour/adjust', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ mode: 'add', expression: '2 bags' }),
      }),
    )
    expect(adjRes.status).toBe(200)
    const adjData = (await adjRes.json()) as { item: { current_qty: number; formattedQty: string } }
    expect(adjData.item.current_qty).toBe(5000)
    expect(adjData.item.formattedQty).toBe('5 kg')

    // Reader can list items (200) but cannot adjust stock (403)
    const readRes = await app.handle(
      new Request('http://localhost/api/inventory/items', {
        headers: { Cookie: `rs_session=${readerSession}` },
      }),
    )
    expect(readRes.status).toBe(200)

    const readerCsrf = generateCsrfToken(readerSession)
    const forbiddenRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour/adjust', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${readerSession}`,
          'x-csrf-token': readerCsrf,
        },
        body: JSON.stringify({ mode: 'use', expression: '100g' }),
      }),
    )
    expect(forbiddenRes.status).toBe(403)
  })

  it('rescans Published recipes, surfaces unmatched & malformed lines, and supports 1-click recipe fix & ignore', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const rescanRes = await app.handle(
      new Request('http://localhost/api/inventory/rescan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: '{}',
      }),
    )
    expect(rescanRes.status).toBe(200)
    const scanData = (await rescanRes.json()) as { recipesScanned: number; totalLines: number }
    expect(scanData.recipesScanned).toBe(1)
    expect(scanData.totalLines).toBeGreaterThan(0)

    const inboxRes = await app.handle(
      new Request('http://localhost/api/inventory/unmatched', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(inboxRes.status).toBe(200)
    const inbox = (await inboxRes.json()) as {
      entries: Array<{ status: string; classification: string; parsedName: string; suggestedFix: string | null }>
    }
    const malformed = inbox.entries.find((e) => e.classification === 'malformed_heading')
    expect(malformed?.suggestedFix).toBe('### Topping')

    // 1-click fix malformed heading in recipe
    const fixRes = await app.handle(
      new Request('http://localhost/api/inventory/unmatched/fix-recipe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          recipeId: 'breakfast/pancakes',
          rawLine: '## Topping:',
          replacementLine: '### Topping',
        }),
      }),
    )
    expect(fixRes.status).toBe(200)
    const updatedMd = fs.readFileSync(path.join(tmpDir, 'breakfast', 'pancakes', 'pancakes.md'), 'utf-8')
    expect(updatedMd).toContain('### Topping')
    expect(updatedMd).not.toContain('- ## Topping:')

    // Ignore Always + Restore (unignore) round-trip
    const ignoreRes = await app.handle(
      new Request('http://localhost/api/inventory/unmatched/ignore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          normalizedText: 'or you can use the jam of your choice',
          sampleRawLine: 'Or you can use the jam of your choice!',
        }),
      }),
    )
    expect(ignoreRes.status).toBe(200)

    const afterIgnore = (await (
      await app.handle(
        new Request('http://localhost/api/inventory/unmatched', {
          headers: { Cookie: `rs_session=${adminSession}` },
        }),
      )
    ).json()) as { ignoredLines: Array<{ normalized_text: string }> }
    expect(afterIgnore.ignoredLines.some((l) => l.normalized_text === 'or you can use the jam of your choice')).toBe(true)

    const restoreRes = await app.handle(
      new Request('http://localhost/api/inventory/unmatched/unignore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ normalizedText: 'or you can use the jam of your choice' }),
      }),
    )
    expect(restoreRes.status).toBe(200)
  })

  it('previews 2x recipe production, deducts atomically, and reverses cleanly via Undo', async () => {
    const previewRes = await app.handle(
      new Request('http://localhost/api/inventory/recipes/breakfast/pancakes/preview?scale=2', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(previewRes.status).toBe(200)
    const preview = (await previewRes.json()) as {
      scale: number
      lines: Array<{ itemId: number; itemSlug: string; deductBaseQty: number; projectedQty: number }>
    }
    expect(preview.scale).toBe(2)
    const flourLine = preview.lines.find((l) => l.itemSlug === 'flour')
    expect(flourLine?.deductBaseQty).toBe(400)
    expect(flourLine?.projectedQty).toBe(4600)

    // 1-click produce
    const adminCsrf = generateCsrfToken(adminSession)
    const prodRes = await app.handle(
      new Request('http://localhost/api/inventory/recipes/breakfast/pancakes/produce', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          scale: 2,
          selections: [{ itemId: flourItemId, deductBaseQty: 400, inputDisplay: '-400 g' }],
        }),
      }),
    )
    expect(prodRes.status).toBe(200)
    const prodData = (await prodRes.json()) as { transactionIds: number[]; deductedCount: number }
    expect(prodData.deductedCount).toBe(1)

    // Verify balance dropped to 4600 g
    const afterRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    const afterDetail = (await afterRes.json()) as { item: { current_qty: number } }
    expect(afterDetail.item.current_qty).toBe(4600)

    // 1-click Undo restores 5000 g
    const undoRes = await app.handle(
      new Request('http://localhost/api/inventory/undo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ txIds: prodData.transactionIds }),
      }),
    )
    expect(undoRes.status).toBe(200)

    const restoredRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    const restored = (await restoredRes.json()) as { item: { current_qty: number } }
    expect(restored.item.current_qty).toBe(5000)

    // Verify SSR Pug pages render cleanly (200 OK, no Pug syntax errors or [object Object])
    const listPage = await app.handle(
      new Request('http://localhost/inventory', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(listPage.status).toBe(200)
    const listHtml = await listPage.text()
    expect(listHtml).toContain('Flour')
    expect(listHtml).not.toContain('[object Object]')

    const detailPage = await app.handle(
      new Request('http://localhost/inventory/flour', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(detailPage.status).toBe(200)
    const detailHtml = await detailPage.text()
    expect(detailHtml).toContain('Flour')
    expect(detailHtml).toContain('Recent Stock History')
    expect(detailHtml).toContain('Merge into Another Item')
  })

  it('merges multiple items (oil + vegetable-oil -> canola-oil) atomically, moving aliases and combining compatible stock', async () => {
    const adminCsrf = generateCsrfToken(adminSession)
    const makeItem = async (name: string, initialQtyExpression: string) => {
      const res = await app.handle(
        new Request('http://localhost/api/inventory/items', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `rs_session=${adminSession}`,
            'x-csrf-token': adminCsrf,
          },
          body: JSON.stringify({ name, baseUnit: 'ml', initialQtyExpression }),
        }),
      )
      expect(res.status).toBe(201)
    }

    await makeItem('Oil', '500 ml')
    await makeItem('Vegetable Oil', '1 L')
    await makeItem('Canola Oil', '2 L')

    const mergeRes = await app.handle(
      new Request('http://localhost/api/inventory/merge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          sourceSlugs: ['oil', 'vegetable-oil'],
          targetSlug: 'canola-oil',
        }),
      }),
    )
    expect(mergeRes.status).toBe(200)
    const merged = (await mergeRes.json()) as {
      target: { slug: string; current_qty: number; formattedQty: string }
      mergedCount: number
      unitWarnings: string[]
    }
    expect(merged.mergedCount).toBe(2)
    expect(merged.unitWarnings).toEqual([])
    expect(merged.target.current_qty).toBe(3500)
    expect(merged.target.formattedQty).toBe('3.5 L')

    // Source items are deleted; aliases moved to canola-oil
    const oldOilRes = await app.handle(
      new Request('http://localhost/api/inventory/items/oil', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(oldOilRes.status).toBe(404)

    const canolaRes = await app.handle(
      new Request('http://localhost/api/inventory/items/canola-oil', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(canolaRes.status).toBe(200)
    const canolaDetail = (await canolaRes.json()) as {
      aliases: Array<{ alias_normalized: string }>
    }
    const aliasNames = canolaDetail.aliases.map((a) => a.alias_normalized)
    expect(aliasNames).toContain('canola oil')
    expect(aliasNames).toContain('oil')
    expect(aliasNames).toContain('vegetable oil')
  })

  it('supports natural pack conversions (1 bag = 50 lb), default receive/count units, atomic bulk-adjust + Undo, and /inventory?mode=bulk SSR', async () => {
    const adminCsrf = generateCsrfToken(adminSession)

    // Natural pack conversion on Flour: 1 bag = 50 lb
    const packRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour/conversions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ unitName: 'bag', amountExpression: '50 lb' }),
      }),
    )
    expect(packRes.status).toBe(200)
    const packData = (await packRes.json()) as {
      conversion: { unit_name: string; to_base_factor: number; display_amount: string }
    }
    expect(packData.conversion.display_amount).toBe('50 lb')
    expect(packData.conversion.to_base_factor).toBeCloseTo(22679.619, 1)

    // Save default receive = bag, default count = kg
    const putRes = await app.handle(
      new Request('http://localhost/api/inventory/items/flour', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ defaultReceiveUnit: 'bag', defaultCountUnit: 'kg' }),
      }),
    )
    expect(putRes.status).toBe(200)
    const putData = (await putRes.json()) as {
      item: { default_receive_unit: string; default_count_unit: string }
    }
    expect(putData.item.default_receive_unit).toBe('bag')
    expect(putData.item.default_count_unit).toBe('kg')

    // Atomic bulk-adjust: receive 1 bag of flour (+50 lb) and set milk to 2 L
    const bulkRes = await app.handle(
      new Request('http://localhost/api/inventory/bulk-adjust', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({
          entries: [
            { slug: 'flour', mode: 'add', expression: '1 bag' },
            { slug: 'milk', mode: 'set', expression: '2 L' },
          ],
        }),
      }),
    )
    expect(bulkRes.status).toBe(200)
    const bulkData = (await bulkRes.json()) as {
      adjustedCount: number
      transactionIds: number[]
      updatedItems: Array<{ slug: string; current_qty: number }>
    }
    expect(bulkData.adjustedCount).toBe(2)
    expect(bulkData.transactionIds).toHaveLength(2)
    expect(bulkData.updatedItems.find((i) => i.slug === 'milk')?.current_qty).toBe(2000)

    // Verify /inventory?mode=bulk renders cleanly with +stockAdjuster & bulk controls
    const bulkPage = await app.handle(
      new Request('http://localhost/inventory?mode=bulk', {
        headers: { Cookie: `rs_session=${adminSession}` },
      }),
    )
    expect(bulkPage.status).toBe(200)
    const bulkHtml = await bulkPage.text()
    expect(bulkHtml).toContain('data-bulk-update-shell="true"')
    expect(bulkHtml).toContain('bag (50 lb)')
    expect(bulkHtml).toContain('fl oz')

    // Multi-line textarea PUT /conversions with multiple sizes + 3-part multi-pack
    const multiPut = await app.handle(
      new Request('http://localhost/api/inventory/items/milk/conversions', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ text: 'case, 6, 1 gal\ncase, 12, 0.5 l' }),
      }),
    )
    expect(multiPut.status).toBe(200)
    const multiData = (await multiPut.json()) as {
      conversions: Array<{ unit_name: string; to_base_factor: number }>
    }
    expect(multiData.conversions).toHaveLength(2)
    expect(multiData.conversions[0].unit_name).toBe('case (6 × 1 gal)')
    expect(multiData.conversions[1].unit_name).toBe('case (12 × 0.5 l)')
    expect(multiData.conversions[1].to_base_factor).toBe(6000)

    // Auto-learn: first `+` receive on Milk (which has empty default_receive_qty & unit) learns `2` + `case (6 × 1 gal)`
    const learnRes = await app.handle(
      new Request('http://localhost/api/inventory/items/milk/adjust', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `rs_session=${adminSession}`,
          'x-csrf-token': adminCsrf,
        },
        body: JSON.stringify({ mode: 'add', expression: '2 case (6 × 1 gal)' }),
      }),
    )
    expect(learnRes.status).toBe(200)
    const learned = (await learnRes.json()) as {
      item: { default_receive_qty: number | null; default_receive_unit: string | null }
    }
    expect(learned.item.default_receive_qty).toBe(2)
    expect(learned.item.default_receive_unit).toBe('case (6 × 1 gal)')

    // Verify Bulk Update Mode renders the 1-tap default pill `+2 case (6 × 1 gal)`
    const bulkAfterLearn = await (
      await app.handle(
        new Request('http://localhost/inventory?mode=bulk', {
          headers: { Cookie: `rs_session=${adminSession}` },
        }),
      )
    ).text()
    expect(bulkAfterLearn).toContain('+2 case (6 × 1 gal)')
  })
})
