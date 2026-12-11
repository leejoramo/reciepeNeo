/**
 * @file Pluggable Content Type Registry (`ContentTypeRegistry`) mapping content type IDs
 * (`recipe`, future `blog-entry`, `page`, `procedure`) to their `schema.json`, `workflow.md`,
 * default/allowed views, and editor templates.
 */

import { getContentType as loadSchemaContentType } from '@/schemaEngine/registry'
import type { ContentTypeModule } from './types'

const typeRegistry = new Map<string, ContentTypeModule>()

/**
 * Registers a content type module in the global `ContentTypeRegistry`.
 *
 * @param mod - ContentTypeModule definition
 */
export function registerContentType(mod: ContentTypeModule): void {
  const id = mod.id.trim().toLowerCase()
  typeRegistry.set(id, { ...mod, id })
}

/**
 * Resolves a registered `ContentTypeModule` by ID.
 *
 * @param id - Content type identifier (e.g. `'recipe'`)
 * @returns ContentTypeModule or null if not registered
 */
export function getContentType(id?: string | null): ContentTypeModule | null {
  if (!id) {
    return null
  }
  return typeRegistry.get(id.trim().toLowerCase()) ?? null
}

/**
 * Lists all registered `ContentTypeModule` definitions in registration order.
 *
 * @returns Array of ContentTypeModule
 */
export function listContentTypes(): ContentTypeModule[] {
  return Array.from(typeRegistry.values())
}

// ── Built-in Type: Recipe ──────────────────────────────────────────────────────

registerContentType({
  id: 'recipe',
  label: 'Recipe',
  pluralLabel: 'Recipes',
  defaultView: 'recipe',
  allowedViews: ['recipe', 'slideshow'],
  editorTemplate: 'editor_recipe.pug',
  getSchema: () => loadSchemaContentType('recipes').definition,
  getWorkflow: () => loadSchemaContentType('recipes').workflow,
})
