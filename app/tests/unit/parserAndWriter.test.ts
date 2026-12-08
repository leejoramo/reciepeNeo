import { describe, expect, it } from 'bun:test'
import {
  formatPrepTimeClock,
  normalizePrepTime,
  parseRecipeMarkdown,
  validateRecipeMarkdown,
} from '@/modules/recipes/parser'
import { serializeRecipe, serializeRecipeFromForm } from '@/modules/recipes/writer'

const SAMPLE_MD = `---
tags: vegetarian, dessert, star
servings: 6.0 portions
---

# Creme Brulee

## Description

Classic baked vanilla custard with caramelized sugar.

## Ingredients

- *600g* heavy cream (40% fat)
- *1* vanilla bean
- *40g* white sugar
- *4* egg yolks
- additional white sugar

## Instructions

1. Preheat oven to 150°C.
2. Bake custard until just set.
`

describe('RecipeMD Parser & Writer', () => {
  it('parses YAML frontmatter, title, description, ingredients, and instructions', () => {
    const recipe = parseRecipeMarkdown(SAMPLE_MD)
    expect(recipe.title).toBe('Creme Brulee')
    expect(recipe.tags).toEqual(['vegetarian', 'dessert', 'star'])
    expect(recipe.yields).toEqual([{ factor: 6, unit: 'portions' }])
    expect(recipe.description).toContain('Classic baked vanilla custard')
    expect(recipe.ingredients.length).toBe(1)
    expect(recipe.ingredients[0].ingredients.length).toBe(5)
    expect(recipe.ingredients[0].ingredients[0].amount).toEqual({ factor: 600, unit: 'g' })
    expect(recipe.ingredients[0].ingredients[0].name).toBe('heavy cream (40% fat)')
    expect(recipe.instructions).toContain('Preheat oven to 150°C')
  })

  it('round-trips a Recipe back to canonical RecipeMD', () => {
    const first = parseRecipeMarkdown(SAMPLE_MD)
    const serialized = serializeRecipe(first)
    const second = parseRecipeMarkdown(serialized)

    expect(second.title).toBe(first.title)
    expect(second.tags).toEqual(first.tags)
    expect(second.yields).toEqual(first.yields)
    expect(second.ingredients[0].ingredients.length).toBe(first.ingredients[0].ingredients.length)
  })

  it('validates compliant and non-compliant recipes accurately', () => {
    const ok = validateRecipeMarkdown(SAMPLE_MD)
    expect(ok.valid).toBe(true)
    expect(ok.errors).toEqual([])

    const bad = validateRecipeMarkdown('Just a random paragraph without sections.')
    expect(bad.valid).toBe(false)
    expect(bad.errors.length).toBeGreaterThanOrEqual(2)
  })

  it('serializes form input cleanly and normalizes prep_time', () => {
    const md = serializeRecipeFromForm({
      title: 'Garlic Toast',
      description: 'Crispy bread',
      tags: 'starter, quick',
      servings: '4 slices',
      prepTime: '1h 5m',
      defaultScales: '8.0, 2.0, 1.0',
      ingredients: '- *4* slices bread\n- *2 tbsp* butter',
      instructions: '1. Toast bread.\n2. Spread butter.',
    })
    expect(md).toContain('prep_time: 1H 05M')
    const parsed = parseRecipeMarkdown(md)
    expect(parsed.title).toBe('Garlic Toast')
    expect(parsed.tags).toEqual(['starter', 'quick'])
    expect(parsed.yields).toEqual([{ factor: 4, unit: 'slices' }])
    expect(parsed.prepTime).toBe('1H 05M')
    expect(parsed.defaultScales).toEqual([8, 2, 1])

    expect(normalizePrepTime('')).toBe('')
    expect(normalizePrepTime('45m')).toBe('45M')
    expect(normalizePrepTime('90m')).toBe('1H 30M')
    expect(normalizePrepTime('02H 00M')).toBe('2H')
    expect(normalizePrepTime('1.5h')).toBe('1H 30M')
    expect(normalizePrepTime('1:15')).toBe('1H 15M')
    expect(normalizePrepTime('0m')).toBeNull()
    expect(normalizePrepTime('soon')).toBeNull()
    expect(formatPrepTimeClock('1H 15M')).toBe('01:15')
    expect(formatPrepTimeClock('45M')).toBe('00:45')
    expect(formatPrepTimeClock('2H')).toBe('02:00')
    expect(formatPrepTimeClock('')).toBe('')
  })
})
