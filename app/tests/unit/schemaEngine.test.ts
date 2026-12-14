import { describe, expect, it } from 'bun:test'
import {
  applyReadonlyFieldProtection,
  canReadContentItem,
  isRevisionCurrent,
  scopeFor,
} from '@/content/contentService'
import { withRepoLock } from '@/content/gitOperations'
import {
  computeDocumentRevision,
  readMarkdownDocument,
  writeMarkdownDocument,
} from '@/content/markdownStore'
import { parseRecipeStatus } from '@/modules/recipes/parser'
import { serializeRecipeFromForm } from '@/modules/recipes/writer'
import { evaluateFieldAccess } from '@/schemaEngine/fieldAccess'
import { createEmptySchemaValues, extractSchemaFormValues } from '@/schemaEngine/formValues'
import { getSchemaWidgetScripts, renderSchemaFields } from '@/schemaEngine/htmlBuilder'
import { getContentType, listContentTypes, validateSchemaConditions } from '@/schemaEngine/registry'
import {
  getAllowedActions,
  normalizeWorkflowState,
  parseWorkflowMarkdown,
  resolveWorkflowAction,
} from '@/schemaEngine/workflowEngine'
import { validateSubmission } from '@/shared/schema-builder'

describe('Schema Engine, workflow.md & Unified Zod Builder', () => {
  it('auto-discovers and validates src/modules/recipes/schema.json and workflow.md', () => {
    const types = listContentTypes()
    expect(types.some((t) => t.id === 'recipes')).toBe(true)

    const recipes = getContentType('recipes')
    expect(recipes.definition.metadata.backend).toBe('markdown')
    expect(recipes.workflow.name).toBe('Recipe Publishing Workflow')
    expect(recipes.workflow.initialState).toBe('Draft')
    expect(recipes.workflow.states).toEqual(['Draft', 'Published', 'Archived'])
  })

  it('defaults missing or unrecognized status to Draft', () => {
    const { workflow } = getContentType('recipes')
    expect(parseRecipeStatus(undefined)).toBe('Draft')
    expect(parseRecipeStatus('bogus_state')).toBe('Draft')
    expect(parseRecipeStatus('published')).toBe('Published')
    expect(normalizeWorkflowState(workflow, 'invalid')).toBe('Draft')
    expect(normalizeWorkflowState(workflow, 'archived')).toBe('Archived')
  })

  it('evaluates role-scoped workflow transitions from workflow.md', () => {
    const { workflow } = getContentType('recipes')

    // Owner (Writer) can Save Draft, but cannot Publish
    const ownerActions = getAllowedActions(workflow, 'Draft', ['Owner', 'Writer'])
    expect(ownerActions.map((a) => a.id)).toEqual(['save_draft'])
    expect(resolveWorkflowAction(workflow, 'Draft', 'publish', ['Owner', 'Writer'])).toBeNull()

    // Publisher can Save Draft and Publish
    const pubActions = getAllowedActions(workflow, 'Draft', ['Publisher'])
    expect(pubActions.map((a) => a.id)).toEqual(['save_draft', 'publish'])
    const publishRule = resolveWorkflowAction(workflow, 'Draft', 'publish', ['Publisher'])
    expect(publishRule?.nextState).toBe('Published')
  })

  it('evaluates visibleIf, readonlyIf, and requiredIf across workflow states', () => {
    const { definition } = getContentType('recipes')

    const draftIng = evaluateFieldAccess(definition.fields.ingredients, {
      currentState: 'Draft',
      userRoles: ['Owner'],
    })
    expect(draftIng).toEqual({ visible: true, readonly: false, required: false })

    const pubIng = evaluateFieldAccess(definition.fields.ingredients, {
      currentState: 'Published',
      userRoles: ['Publisher'],
    })
    expect(pubIng).toEqual({ visible: true, readonly: false, required: true })

    const archIng = evaluateFieldAccess(definition.fields.ingredients, {
      currentState: 'Archived',
      userRoles: ['Publisher'],
    })
    expect(archIng).toEqual({ visible: true, readonly: true, required: false })

    const archImg = evaluateFieldAccess(definition.fields.images, {
      currentState: 'Archived',
      userRoles: ['Publisher'],
    })
    expect(archImg).toEqual({ visible: true, readonly: true, required: false })
  })

  it('validates Draft permissively and Published strictly via shared jitless Zod builder', () => {
    const { definition } = getContentType('recipes')
    const draftPayload = {
      title: 'WIP Chili',
      category: 'dinner',
      ingredients: '',
      instructions: '',
    }

    const draftRes = validateSubmission(definition, draftPayload, {
      currentState: 'Draft',
      userRoles: ['Owner'],
    })
    expect(draftRes.success).toBe(true)

    const pubRes = validateSubmission(definition, draftPayload, {
      currentState: 'Published',
      userRoles: ['Publisher'],
    })
    expect(pubRes.success).toBe(false)
    expect(pubRes.fieldErrors.ingredients).toBeDefined()
    expect(pubRes.fieldErrors.instructions).toBeDefined()
  })

  it('pre-renders Blades CSS Pug field widgets with labels and accessible error slots', () => {
    const { definition } = getContentType('recipes')
    const fields = renderSchemaFields(definition, {
      context: { currentState: 'Published', userRoles: ['Publisher'] },
      values: { title: 'Test Soup', category: 'starter' },
      fieldErrors: { ingredients: 'Ingredients is required' },
      dynamicOptions: { category: ['starter', 'dessert'], tags: ['quick'] },
    })

    expect(fields.title).toContain('id="field_title"')
    expect(fields.title).toContain('value="Test Soup"')
    expect(fields.ingredients).toContain('data-tiptap-editor="true"')
    expect(fields.ingredients).toContain('data-preset="ingredients"')
    expect(fields.ingredients).toContain('aria-invalid="true"')
    expect(fields.ingredients).toContain('Ingredients is required')

    // Auto-registered widget scripts are deduplicated even with 3 Tiptap fields
    const scripts = getSchemaWidgetScripts(definition, {
      currentState: 'Draft',
      userRoles: ['Owner'],
    })
    expect(scripts).toEqual([
      '/static/js/scale-presets-editor.js',
      '/static/js/tag-chips-editor.js',
      '/static/js/tiptap-editor.js',
      '/static/js/image-gallery-editor.js',
      '/static/js/client-validation.js',
    ])
  })

  it('creates empty values and extracts schema-driven form values from request bodies', () => {
    const { definition } = getContentType('recipes')

    const empty = createEmptySchemaValues(definition, { category: 'dinner' })
    expect(empty.title).toBe('')
    expect(empty.category).toBe('dinner')
    expect(empty.images).toBeUndefined()

    const extracted = extractSchemaFormValues(
      definition,
      {
        title: 'Sourdough Boule',
        category: 'breads',
        tags: 'sourdough, baking',
        ingredients: '- *500g* flour',
        instructions: 'Bake.',
        extraIgnoredField: 'should-not-appear',
      },
      { category: 'artisan-breads' },
    )
    expect(extracted.title).toBe('Sourdough Boule')
    expect(extracted.category).toBe('artisan-breads')
    expect(extracted.tags).toEqual(['sourdough', 'baking'])
    expect(extracted.servings).toBe('')
    expect(extracted.images).toBeUndefined()
    expect('extraIgnoredField' in extracted).toBe(false)
  })

  it('validates workflow.md role names and graph reachability at load time', () => {
    const badRoleWorkflow = `---
name: Bad Role Workflow
initialState: Draft
---
| Current State | Action | Roles | Next State |
| :--- | :--- | :--- | :--- |
| Draft | Publish [primary] | Publsher | Published |
`
    expect(() => parseWorkflowMarkdown(badRoleWorkflow)).toThrow('unknown role "Publsher"')

    const { definition, workflow } = getContentType('recipes')
    const badSchemaDef = {
      ...definition,
      fields: {
        ...definition.fields,
        title: {
          ...definition.fields.title,
          requiredIf: { Published: ['Publsher'] },
        },
      },
    }
    expect(() => validateSchemaConditions(badSchemaDef, workflow)).toThrow('unknown role "Publsher"')
  })

  it('preserves unknown frontmatter keys and extra ## sections losslessly on Markdown round-trip', () => {
    const { definition } = getContentType('recipes')
    const handEdited = `---
status: published
author: lee
description: Velvety roasted tomato soup.
source: Grandma's Notebook
cook_time: 20m
tags:
  - comfort
servings: 4 portions
---

# Tomato Soup

## Ingredients

- *4* tomatoes

## Instructions

1. Simmer.

## Notes

Serve with grilled cheese!
`
    const read = readMarkdownDocument(definition, handEdited)
    expect(read.values.source).toBe("Grandma's Notebook")
    expect(read.extraFrontmatter.cook_time).toBe('20m')
    expect(read.extraSections.map((s) => s.heading)).toEqual(['Notes'])

    const rewritten = writeMarkdownDocument(
      definition,
      { ...read.values, title: 'Roasted Tomato Soup' },
      { originalRaw: handEdited, status: 'Published', author: 'lee' },
    )
    expect(rewritten).toContain('source: "Grandma\'s Notebook"')
    expect(rewritten).toContain('cook_time: 20m')
    expect(rewritten).toContain('## Notes')
    expect(rewritten).toContain('Serve with grilled cheese!')

    const recipeRewritten = serializeRecipeFromForm({
      title: 'Roasted Tomato Soup',
      status: 'Published',
      author: 'lee',
      description: 'Updated description.',
      source: "Grandma's Notebook",
      tags: 'comfort',
      servings: '4 portions',
      ingredients: '- *4* tomatoes',
      instructions: '1. Simmer.',
      originalRaw: handEdited,
    })
    expect(recipeRewritten).toContain('source: "Grandma\'s Notebook"')
    expect(recipeRewritten).toContain('## Notes')
    expect(recipeRewritten).toContain('Serve with grilled cheese!')

    expect(isRevisionCurrent(computeDocumentRevision(handEdited), handEdited)).toBe(true)
    expect(isRevisionCurrent('stale-rev', handEdited)).toBe(false)
  })

  it('enforces per-field readonlyIf protection, content-scoped visibility, and per-repo Git mutex', async () => {
    const { definition } = getContentType('recipes')
    const protectedVals = applyReadonlyFieldProtection(
      definition,
      { currentState: 'Archived', userRoles: ['Publisher'] },
      { title: 'Tampered Title', description: 'Tampered' },
      { title: 'Original Title', description: 'Original' },
    )
    expect(protectedVals.title).toBe('Original Title')
    expect(protectedVals.description).toBe('Original')

    const readerUser = {
      id: 10,
      username: 'reader1',
      email: 'reader1@example.com',
      displayName: 'Reader',
      groups: [],
      roles: ['Reader'],
      permissions: new Set<'content:read'>(['content:read']),
      grants: [{ roleName: 'Reader', scopePath: '/recipes/breakfast', permissions: ['content:read'] }],
    }
    expect(canReadContentItem(readerUser, scopeFor('recipes', 'breakfast', 'waffles'), 'Published', 'lee')).toBe(true)
    expect(canReadContentItem(readerUser, scopeFor('recipes', 'breakfast', 'waffles'), 'Draft', 'lee')).toBe(false)
    expect(canReadContentItem(readerUser, scopeFor('recipes', 'breakfast', 'waffles'), 'Archived', 'lee')).toBe(false)
    expect(canReadContentItem(readerUser, scopeFor('recipes', 'dinner', 'steak'), 'Published', 'lee')).toBe(false)

    // Verify withRepoLock serializes concurrent async tasks strictly in order
    const order: number[] = []
    await Promise.all([
      withRepoLock('/tmp/fake-repo-lock-test', async () => {
        await Bun.sleep(20)
        order.push(1)
      }),
      withRepoLock('/tmp/fake-repo-lock-test', async () => {
        order.push(2)
      }),
    ])
    expect(order).toEqual([1, 2])
  })
})
