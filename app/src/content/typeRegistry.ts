/**
 * @file Auto-discovering Content Type Registry (`ContentTypeRegistry`) that reads declarative
 * content-type metadata (`label`, `pluralLabel`, `defaultView`, `allowedViews`, `editorTemplate`)
 * directly from each module's `src/modules/<dir>/schema.json` as the single source of truth.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getContentType as loadSchemaContentType } from '@/schemaEngine/registry'
import type { ContentTypeModule } from './types'

const MODULES_DIR = path.resolve(import.meta.dir, '..', 'modules')
const typeRegistry = new Map<string, ContentTypeModule>()
let discovered = false

/**
 * Auto-discovers all content-type modules containing a `schema.json` under `src/modules/`.
 * Runs once lazily and uses each `schema.json` as the single source of truth.
 */
function ensureBuiltInTypesDiscovered(): void {
  if (discovered) {
    return
  }
  discovered = true
  if (!fs.existsSync(MODULES_DIR)) {
    return
  }

  const dirs = fs
    .readdirSync(MODULES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()

  // Prioritize 'recipes' first for deterministic listing order
  dirs.sort((a, b) => {
    if (a === 'recipes') {
      return -1
    }
    if (b === 'recipes') {
      return 1
    }
    return a.localeCompare(b)
  })

  for (const dirName of dirs) {
    const schemaPath = path.join(MODULES_DIR, dirName, 'schema.json')
    if (!fs.existsSync(schemaPath)) {
      continue
    }
    const loaded = loadSchemaContentType(dirName)
    const def = loaded.definition
    const meta = def.metadata
    const canonicalId = (meta.contentTypeId || def.id).trim().toLowerCase()
    if (typeRegistry.has(canonicalId)) {
      continue
    }
    const label = meta.label || def.name
    const pluralLabel = meta.pluralLabel || `${label}s`
    const defaultView = meta.defaultView || 'document'
    const allowedViews =
      Array.isArray(meta.allowedViews) && meta.allowedViews.length > 0
        ? meta.allowedViews
        : [defaultView, 'slideshow']
    const editorTemplate = meta.editorTemplate || 'content_editor.pug'

    typeRegistry.set(canonicalId, {
      id: canonicalId,
      label,
      pluralLabel,
      defaultView,
      allowedViews,
      editorTemplate,
      getSchema: () => loadSchemaContentType(dirName).definition,
      getWorkflow: () => loadSchemaContentType(dirName).workflow,
    })
  }
}

/**
 * Registers a content type module in the global `ContentTypeRegistry`.
 *
 * @param mod - ContentTypeModule definition
 */
export function registerContentType(mod: ContentTypeModule): void {
  ensureBuiltInTypesDiscovered()
  const id = mod.id.trim().toLowerCase()
  typeRegistry.set(id, { ...mod, id })
}

/**
 * Resolves a registered `ContentTypeModule` by ID.
 *
 * @param id - Content type identifier (e.g. `'recipe'`, `'blog-entry'`, `'page'`, `'procedure'`)
 * @returns ContentTypeModule or null if not registered
 */
export function getContentType(id?: string | null): ContentTypeModule | null {
  ensureBuiltInTypesDiscovered()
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
  ensureBuiltInTypesDiscovered()
  return Array.from(typeRegistry.values())
}
