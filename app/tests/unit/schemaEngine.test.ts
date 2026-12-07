import { describe, expect, it } from 'bun:test'
import { parseRecipeStatus } from '@/modules/recipes/parser'
import { evaluateFieldAccess } from '@/schemaEngine/fieldAccess'
import { createEmptySchemaValues, extractSchemaFormValues } from '@/schemaEngine/formValues'
import { getSchemaWidgetScripts, renderSchemaFields } from '@/schemaEngine/htmlBuilder'
import { getContentType, listContentTypes } from '@/schemaEngine/registry'
import {
  getAllowedActions,
  normalizeWorkflowState,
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
    expect(extracted.tags).toBe('sourdough, baking')
    expect(extracted.servings).toBe('')
    expect(extracted.images).toBeUndefined()
    expect('extraIgnoredField' in extracted).toBe(false)
  })
})
