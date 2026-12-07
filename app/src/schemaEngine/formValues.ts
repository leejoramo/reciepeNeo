/**
 * @file Generic schema-driven form value extraction and default initialization helpers.
 * Eliminates repetitive per-field `String(body.x ?? '')` mapping in content-type routes.
 */

import type { ContentTypeDefinition, WidgetType } from './types'

const NON_SCALAR_WIDGETS = new Set<WidgetType>(['file', 'image-dropzone', 'image-gallery'])

/**
 * Creates a blank initial values map for a content type's `GET /new` form route
 * based on `definition.fields`, honoring any `field.defaultValue` entries.
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param defaults - Optional per-field initial overrides
 * @returns Initial field values record
 */
export function createEmptySchemaValues(
  definition: ContentTypeDefinition,
  defaults?: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const [name, field] of Object.entries(definition.fields)) {
    if (NON_SCALAR_WIDGETS.has(field.widget)) {
      continue
    }
    if (field.defaultValue !== undefined) {
      values[name] = field.defaultValue
    } else if (field.widget === 'checkbox') {
      values[name] = false
    } else {
      values[name] = ''
    }
  }

  if (defaults) {
    Object.assign(values, defaults)
  }

  return values
}

/**
 * Extracts and normalizes scalar field values from an HTTP request body using
 * `definition.fields` as the single source of truth.
 *
 * Skips file/gallery widgets (`file`, `image-dropzone`, `image-gallery`) because
 * multipart uploads are processed separately. Any keys in `overrides` take precedence
 * over raw body values (e.g. derived `category` from `newCategory || category`).
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param body - Raw parsed form/JSON request body
 * @param overrides - Optional derived field values that override raw body values
 * @returns Normalized field values record ready for `validateSubmission()`
 */
export function extractSchemaFormValues(
  definition: ContentTypeDefinition,
  body: Record<string, unknown>,
  overrides?: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const [name, field] of Object.entries(definition.fields)) {
    if (NON_SCALAR_WIDGETS.has(field.widget)) {
      continue
    }
    const raw = body[name]
    if (field.widget === 'checkbox') {
      values[name] = raw === true || raw === 'true' || raw === 'on' || raw === '1'
    } else {
      values[name] = raw === undefined || raw === null ? '' : String(raw)
    }
  }

  if (overrides) {
    Object.assign(values, overrides)
  }

  return values
}
