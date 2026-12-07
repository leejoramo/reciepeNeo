/**
 * @file Auto-discovery registry for content-type modules (`src/modules/<type>/schema.json` + `workflow.md`).
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'
import { contentTypeDefinitionSchema } from './definitionSchema'
import type { ContentTypeDefinition, WorkflowDefinition } from './types'
import { KNOWN_WORKFLOW_ROLES, parseWorkflowMarkdown } from './workflowEngine'

/**
 * Cross-validates all `visibleIf`, `readonlyIf`, and `requiredIf` state/role references in
 * `schema.json` against `workflow.states` and `KNOWN_WORKFLOW_ROLES` so typos fail fast at load.
 *
 * @param definition - Parsed ContentTypeDefinition from `schema.json`
 * @param workflow - Parsed WorkflowDefinition from `workflow.md`
 * @throws Error if any unknown state or role is referenced
 */
export function validateSchemaConditions(
  definition: ContentTypeDefinition,
  workflow: WorkflowDefinition,
): void {
  const validStates = new Set(workflow.states.map((s) => s.toLowerCase()))
  const errors: string[] = []

  for (const [fieldName, field] of Object.entries(definition.fields)) {
    const condMaps = [
      ['visibleIf', field.visibleIf],
      ['readonlyIf', field.readonlyIf],
      ['requiredIf', field.requiredIf],
    ] as const

    for (const [condName, map] of condMaps) {
      if (!map) {
        continue
      }
      for (const [state, roles] of Object.entries(map)) {
        if (state !== '*' && !validStates.has(state.trim().toLowerCase())) {
          errors.push(
            `Field "${fieldName}".${condName} references unknown workflow state "${state}"`,
          )
        }
        for (const role of roles) {
          if (!KNOWN_WORKFLOW_ROLES.has(role.trim().toLowerCase())) {
            errors.push(
              `Field "${fieldName}".${condName}["${state}"] references unknown role "${role}"`,
            )
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid schema.json "${definition.id}" conditions:\n- ${errors.join('\n- ')}`)
  }
}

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
  validateSchemaConditions(definition, workflow)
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
