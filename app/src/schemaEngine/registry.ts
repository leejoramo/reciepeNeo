/**
 * @file Auto-discovery registry for content-type modules (`src/modules/<type>/schema.json` + `workflow.md`).
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'
import { contentTypeDefinitionSchema } from './definitionSchema'
import type { ContentTypeDefinition, WorkflowDefinition } from './types'
import { parseWorkflowMarkdown } from './workflowEngine'

const log = createLogger(relativePath(import.meta.url))
const MODULES_DIR = path.resolve(import.meta.dir, '..', 'modules')

/**
 * Loaded content-type bundle pairing validated `schema.json`, parsed `workflow.md`, and module paths.
 */
export interface LoadedContentType {
  id: string
  moduleDir: string
  definition: ContentTypeDefinition
  workflow: WorkflowDefinition
  editorTemplatePath: string
}

const cache = new Map<string, LoadedContentType>()

/**
 * Clears the in-memory content-type registry cache (primarily for tests).
 */
export function clearContentTypeCache(): void {
  cache.clear()
}

/**
 * Loads and validates a single content-type module from `src/modules/<id>/`.
 *
 * @param id - Module folder / content-type ID (e.g. `'recipes'`)
 * @returns LoadedContentType bundle
 */
export function getContentType(id: string): LoadedContentType {
  const isDev = getConfig().appEnv === 'development'
  if (!isDev) {
    const cached = cache.get(id)
    if (cached) {
      return cached
    }
  }

  const moduleDir = path.join(MODULES_DIR, id)
  const schemaPath = path.join(moduleDir, 'schema.json')
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Content type schema not found: ${schemaPath}`)
  }

  const rawJson = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'))
  const definition = contentTypeDefinitionSchema.parse(rawJson)

  const workflowFile = definition.metadata.workflowFile || 'workflow.md'
  const workflowPath = path.join(moduleDir, workflowFile)
  if (!fs.existsSync(workflowPath)) {
    throw new Error(`Workflow definition not found: ${workflowPath}`)
  }

  const workflow = parseWorkflowMarkdown(fs.readFileSync(workflowPath, 'utf-8'))
  const editorTemplatePath = path.join(moduleDir, 'editor.pug')

  const loaded: LoadedContentType = {
    id: definition.id,
    moduleDir,
    definition,
    workflow,
    editorTemplatePath,
  }

  if (!isDev) {
    cache.set(id, loaded)
  }
  log.DEBUG(`Loaded content type "${id}" (${Object.keys(definition.fields).length} fields, ${workflow.states.length} states)`)
  return loaded
}

/**
 * Discovers all content-type modules under `src/modules/` that contain a `schema.json`.
 *
 * @returns Array of LoadedContentType bundles
 */
export function listContentTypes(): LoadedContentType[] {
  if (!fs.existsSync(MODULES_DIR)) {
    return []
  }

  const results: LoadedContentType[] = []
  for (const entry of fs.readdirSync(MODULES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const schemaPath = path.join(MODULES_DIR, entry.name, 'schema.json')
    if (fs.existsSync(schemaPath)) {
      results.push(getContentType(entry.name))
    }
  }
  return results.sort((a, b) => a.id.localeCompare(b.id))
}
