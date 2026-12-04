#!/usr/bin/env bun
/**
 * @fileoverview Generates `runtime_schemas/content-definition.schema.json` from Zod v4
 * so editors provide full IntelliSense and validation when authoring module `schema.json` files.
 *
 * @category schema
 * @alias gen-schema
 * @usage rs_tools generate-content-schema
 */

import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { contentTypeDefinitionSchema } from '@/schemaEngine/definitionSchema'

const APP_ROOT = path.resolve(import.meta.dir, '../../..')
const OUT_PATH = path.join(APP_ROOT, 'runtime_schemas', 'content-definition.schema.json')

/**
 * Emits the JSON Schema document for `src/modules/<type>/schema.json` files.
 *
 * @returns Output file path
 */
export function generateContentDefinitionSchema(): string {
  const jsonSchema = z.toJSONSchema(contentTypeDefinitionSchema)
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true })
  fs.writeFileSync(OUT_PATH, `${JSON.stringify(jsonSchema, null, 2)}\n`, 'utf-8')
  console.log(`[gen:schema] Generated ${path.relative(APP_ROOT, OUT_PATH)}`)
  return OUT_PATH
}

if (import.meta.main) {
  generateContentDefinitionSchema()
}
