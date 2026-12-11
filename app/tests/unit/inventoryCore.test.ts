import { describe, expect, it } from 'bun:test'
import {
  extractRecipeIngredientLines,
  findCloseSpellingSuggestion,
  levenshteinDistance,
  normalizeIngredientName,
  singularizeIngredientPhrase,
} from '@/modules/inventory/extractor'
import { decorateIngredientsHtml } from '@/modules/inventory/highlight'
import {
  convertToBaseUnit,
  formatStockQuantity,
  getUnitOptionsForItem,
  normalizeUnitName,
  parsePackConversionExpression,
  parsePackLinesTextarea,
  parseQuantityExpression,
  resolveDefaultUnit,
  suggestBaseUnitFromRecipeUnit,
} from '@/modules/inventory/units'

describe('Inventory Units Engine', () => {
  it('normalizes standard and custom pack unit names', () => {
    expect(normalizeUnitName('grams')).toBe('g')
    expect(normalizeUnitName('TBLS.')).toBe('tbsp')
    expect(normalizeUnitName('Liters')).toBe('l')
    expect(normalizeUnitName('bags')).toBe('bag')
    expect(normalizeUnitName('cases')).toBe('case')
    expect(normalizeUnitName('boxes')).toBe('box')
    expect(normalizeUnitName('')).toBe('')
  })

  it('performs automatic same-family conversions and per-item custom pack/density conversions', () => {
    expect(convertToBaseUnit(2.5, 'kg', 'g')?.baseQty).toBe(2500)
    expect(convertToBaseUnit(1, 'lb', 'g')?.baseQty).toBeCloseTo(453.592, 2)
    expect(convertToBaseUnit(1.5, 'L', 'ml')?.baseQty).toBe(1500)
    expect(convertToBaseUnit(2, 'tbsp', 'ml')?.baseQty).toBeCloseTo(29.574, 2)
    expect(convertToBaseUnit(2, 'dozen', 'each')?.baseQty).toBe(24)
    expect(convertToBaseUnit(4, null, 'each')?.baseQty).toBe(4)

    // Cross-family without custom conversion degrades gracefully to null
    expect(convertToBaseUnit(1, 'cup', 'g')).toBeNull()
    expect(convertToBaseUnit(1, 'pinch', 'g')).toBeNull()

    // With custom item conversions (pack + density)
    const flourConvs = [
      { unit_name: 'bag', to_base_factor: 2000 },
      { unit_name: 'cup', to_base_factor: 120 },
    ]
    expect(convertToBaseUnit(2, 'bags', 'g', flourConvs)?.baseQty).toBe(4000)
    expect(convertToBaseUnit(1.5, 'cups', 'g', flourConvs)?.baseQty).toBe(180)
  })

  it('parses human-friendly quick-entry stock expressions', () => {
    expect(parseQuantityExpression('+2 bags')).toEqual({ sign: '+', factor: 2, unit: 'bags' })
    expect(parseQuantityExpression('-500g')).toEqual({ sign: '-', factor: 500, unit: 'g' })
    expect(parseQuantityExpression('1 1/2 cups')).toEqual({
      sign: null,
      factor: 1.5,
      unit: 'cups',
    })
    expect(parseQuantityExpression('12')).toEqual({ sign: null, factor: 12, unit: null })
    expect(parseQuantityExpression('not-a-number')).toBeNull()
  })

  it('formats stock quantities nicely and suggests base units', () => {
    expect(formatStockQuantity(2400, 'g')).toBe('2.4 kg')
    expect(formatStockQuantity(450, 'g')).toBe('450 g')
    expect(formatStockQuantity(1500, 'ml')).toBe('1.5 L')
    expect(formatStockQuantity(250, 'ml')).toBe('250 ml')
    expect(formatStockQuantity(18, 'each')).toBe('18')
    expect(suggestBaseUnitFromRecipeUnit('kg')).toBe('g')
    expect(suggestBaseUnitFromRecipeUnit('tbsp')).toBe('ml')
    expect(suggestBaseUnitFromRecipeUnit(null)).toBe('each')
  })

  it('builds grouped unit options (including fl oz), resolves receive/count defaults, and parses natural pack expressions', () => {
    const bagPack = parsePackConversionExpression('50 lb', 'g')
    expect(bagPack?.displayAmount).toBe('50 lb')
    expect(bagPack?.toBaseFactor).toBeCloseTo(22679.619, 2)

    // Chained pack conversion: 1 case = 12 bags
    const casePack = parsePackConversionExpression('12 bags', 'g', [
      { unit_name: 'bag', to_base_factor: bagPack!.toBaseFactor },
    ])
    expect(casePack?.toBaseFactor).toBeCloseTo(22679.619 * 12, 0)

    const flourOpts = getUnitOptionsForItem('g', [
      { unit_name: 'bag', to_base_factor: bagPack!.toBaseFactor, display_amount: '50 lb' },
    ])
    expect(flourOpts[0]).toMatchObject({ value: 'bag', label: 'bag (50 lb)', group: 'custom' })
    expect(flourOpts.map((u) => u.value)).toContain('kg')
    expect(flourOpts.map((u) => u.value)).toContain('lb')

    const volOpts = getUnitOptionsForItem('ml')
    expect(volOpts.map((u) => u.value)).toContain('fl oz')
    expect(volOpts.map((u) => u.value)).toContain('gal')

    expect(resolveDefaultUnit('g', 'add', 'bag', 'kg')).toBe('bag')
    expect(resolveDefaultUnit('g', 'set', 'bag', 'kg')).toBe('kg')
    expect(resolveDefaultUnit('g', 'add', null, null)).toBe('kg')
    expect(resolveDefaultUnit('ml', 'set', null, null)).toBe('l')
    expect(resolveDefaultUnit('each', 'add', null, null)).toBe('each')
  })

  it('parses multi-line pack conversion textareas (weights, counts, and 3-part multi-pack measures)', () => {
    const weights = parsePackLinesTextarea(
      'bag, 50 lbs\nbag, 25 lbs\nbox, 10 kg\nbag, 5 lbs',
      'g',
    )
    expect(weights.errors).toEqual([])
    expect(weights.rules).toHaveLength(4)
    expect(weights.rules[0].unitName).toBe('bag (50 lbs)')
    expect(weights.rules[1].unitName).toBe('bag (25 lbs)')
    expect(weights.rules[2].toBaseFactor).toBe(10000)

    const counts = parsePackLinesTextarea('case, 32\ncase, 12', 'each')
    expect(counts.errors).toEqual([])
    expect(counts.rules.map((r) => [r.unitName, r.toBaseFactor])).toEqual([
      ['case (32)', 32],
      ['case (12)', 12],
    ])

    const multiVol = parsePackLinesTextarea('case, 6, 1 gal\ncase, 12, 0.5 l', 'ml')
    expect(multiVol.errors).toEqual([])
    expect(multiVol.rules[0].unitName).toBe('case (6 × 1 gal)')
    expect(multiVol.rules[0].toBaseFactor).toBeCloseTo(6 * 3785.411784, 1)
    expect(multiVol.rules[1].unitName).toBe('case (12 × 0.5 l)')
    expect(multiVol.rules[1].toBaseFactor).toBe(6000)
  })
})

describe('Inventory 4-Bucket Ingredient Extractor', () => {
  it('normalizes prep adjectives, parentheticals, and singular/plural variants', () => {
    expect(singularizeIngredientPhrase('eggs')).toBe('egg')
    expect(singularizeIngredientPhrase('blueberries')).toBe('blueberry')
    expect(singularizeIngredientPhrase('egg yolks')).toBe('egg yolk')
    expect(singularizeIngredientPhrase('raisins')).toBe('raisins')

    expect(normalizeIngredientName('soft butter')).toBe('butter')
    expect(normalizeIngredientName('soured cream (Schmand)')).toBe('soured cream')
    expect(normalizeIngredientName('fresh ground pepper')).toBe('pepper')
    expect(normalizeIngredientName('oil for the pan')).toBe('oil')
  })

  it('computes Levenshtein distance and suggests close spelling fixes', () => {
    expect(levenshteinDistance('blueberrys', 'blueberries')).toBe(2)
    expect(
      findCloseSpellingSuggestion('blueberry', ['blueberry', 'strawberry']),
    ).toBeNull()
    expect(
      findCloseSpellingSuggestion('blueberrys', ['blueberry', 'strawberry']),
    ).toBe('blueberry')
  })

  it('extracts non-bulleted lines starting with emphasized amounts while ignoring plain notes', () => {
    const section = [
      '*0.36 kg* water (warm, but not over 110F)  ',
      '*0.7 kg* oat milk (room temperature)  ',
      '*1.85 kg* flour  ',
      '*1/4 teaspoons* cumin  ',
      '(If you end up with 1/2 an avocado, wrap it)',
      '_Serve warm with syrup_',
      '> Kitchen note: do not overheat',
      '### Glaze',
    ].join('\n')

    const parsed = extractRecipeIngredientLines(section)
    expect(parsed.map((p) => p.normalizedName)).toEqual(['water', 'oat milk', 'flour', 'cumin'])
    expect(parsed[0].amountFactor).toBe(0.36)
    expect(parsed[0].amountUnit).toBe('kg')
    expect(parsed[2].amountFactor).toBe(1.85)
    expect(parsed[2].amountUnit).toBe('kg')
    expect(parsed[3].amountFactor).toBe(0.25)
    expect(parsed[3].amountUnit).toBe('teaspoons')
  })

  it('classifies real recipe lines across all 4 heuristic buckets', () => {
    const sampleSection = [
      '- *350g* blueberrys',
      '- *200g* soured cream (Schmand)',
      '- *200ml* milk (+*4tbsp* if needed)',
      '- *2 large* eggs',
      '- +*1tsp* baking soda',
      '- oil or butter for the pan',
      '- *40g* raisins (optional)',
      '- water (if needed for blending)',
      '- (Serve warm with maple syrup)',
      '> Plain blockquote note ignored silently',
      '- ## Topping:',
      '- 1. *1 cup* Rice',
      '- Or you can use the jam of your choice!',
    ].join('\n')

    const results = extractRecipeIngredientLines(sampleSection)

    // Blueberrys parsed cleanly
    const blue = results.find((r) => r.parsedName === 'blueberrys')
    expect(blue?.amountFactor).toBe(350)
    expect(blue?.amountUnit).toBe('g')
    expect(blue?.isDefault).toBe(true)

    // Soured cream strips (Schmand) into note
    const cream = results.find((r) => r.normalizedName === 'soured cream')
    expect(cream?.note).toBe('Schmand')

    // Milk ignores everything inside `(+*4tbsp* if needed)` consistently
    const milkEntries = results.filter((r) => r.normalizedName === 'milk')
    expect(milkEntries).toHaveLength(1)
    expect(milkEntries[0].amountFactor).toBe(200)
    expect(milkEntries[0].isDefault).toBe(true)
    expect(milkEntries[0].isOptional).toBe(false)

    // `*2 large* eggs` strips size modifier and singularizes
    const eggs = results.find((r) => r.normalizedName === 'egg')
    expect(eggs?.amountFactor).toBe(2)
    expect(eggs?.amountUnit).toBeNull()

    // Leading `+` stripped on baking soda
    const soda = results.find((r) => r.normalizedName === 'baking soda')
    expect(soda?.amountFactor).toBe(1)
    expect(soda?.amountUnit).toBe('tsp')

    // Alternatives: first option (`oil`) is default, second (`butter`) is not
    const alts = results.filter((r) => r.altGroup !== null)
    expect(alts).toHaveLength(2)
    expect(alts[0].normalizedName).toBe('oil')
    expect(alts[0].isDefault).toBe(true)
    expect(alts[1].normalizedName).toBe('butter')
    expect(alts[1].isDefault).toBe(false)

    // Optional add-on defaults to NONE (isDefault = false)
    const raisins = results.find((r) => r.normalizedName === 'raisins')
    expect(raisins?.isOptional).toBe(true)
    expect(raisins?.isDefault).toBe(false)

    // Parenthesized whole-line `(Serve warm...)` is auto-ignored; `water` is no longer hardcoded in extractor
    const water = results.find((r) => r.normalizedName === 'water')
    expect(water?.status).toBe('unmatched')
    const parenNote = results.find((r) => r.rawLine.startsWith('(Serve'))
    expect(parenNote?.status).toBe('ignored')
    expect(parenNote?.classification).toBe('auto_ignored')
    expect(parenNote?.note).toBe('Ignored via ()')

    // Bullet-wrapped heading -> Malformed with 1-click fix `### Topping`
    const badHeading = results.find((r) => r.classification === 'malformed_heading')
    expect(badHeading?.status).toBe('malformed')
    expect(badHeading?.suggestedFix).toBe('### Topping')

    // Numbered bullet -> Malformed with 1-click fix `- *1 cup* Rice`
    const badNum = results.find((r) => r.classification === 'malformed_numbered')
    expect(badNum?.status).toBe('malformed')
    expect(badNum?.suggestedFix).toBe('- *1 cup* Rice')

    // Prose serving suggestion classified as `prose`
    const prose = results.find((r) => r.classification === 'prose')
    expect(prose?.rawLine).toContain('jam of your choice')
  })

  it('decorates matched ingredients in rendered HTML with subtle highlight triggers', () => {
    const html = '<ul><li><span class="amount">200g</span> flour</li><li><span class="amount">2</span> eggs</li></ul>'
    const decorated = decorateIngredientsHtml(html, [
      {
        lineIndex: 0,
        rawLine: '*200g* flour',
        parsedName: 'flour',
        itemId: 1,
        itemSlug: 'flour',
        itemName: 'Flour',
        baseUnit: 'g',
        currentQty: 2400,
        formattedQty: '2.4 kg',
        status: 'ok',
        locationPath: 'Dry Pantry › Shelf 1',
      },
      {
        lineIndex: 1,
        rawLine: '*2* eggs',
        parsedName: 'eggs',
        itemId: 2,
        itemSlug: 'egg',
        itemName: 'Egg',
        baseUnit: 'each',
        currentQty: 0,
        formattedQty: '0',
        status: 'out',
        locationPath: null,
      },
    ])
    expect(decorated).toContain('class="inv-ingredient-hl is-ok"')
    expect(decorated).toContain('data-inv-slug="flour"')
    expect(decorated).toContain('data-inv-qty="2.4 kg"')
    expect(decorated).toContain('>flour</button>')
    expect(decorated).toContain('class="inv-ingredient-hl is-out"')
    expect(decorated).toContain('class="inv-out-icon"')
  })
})
