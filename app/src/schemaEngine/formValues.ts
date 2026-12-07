/**
 * @file Generic schema-driven form value extraction and default initialization helpers.
 * Powered by `WIDGET_MANIFEST` so widgets own their own coercion and serialization.
 */

import type { ContentTypeDefinition } from './types'
import { getWidgetManifest } from './widgetManifest'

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
    const manifest = getWidgetManifest(field.widget)
    if (manifest.nonScalar) {
      continue
    }
    if (field.defaultValue !== undefined) {
      values[name] = field.defaultValue
    } else if (field.widget === 'checkbox') {
      values[name] = false
    } else if (field.type === 'string[]') {
      values[name] = []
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
 * `definition.fields` and `WIDGET_MANIFEST` as the single source of truth.
 *
 * Skips non-scalar upload widgets (`file`, `image-dropzone`, `image-gallery`) because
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
    const manifest = getWidgetManifest(field.widget)
    if (manifest.nonScalar) {
      continue
    }
    values[name] = manifest.normalize(body[name], field.type)
  }

  if (overrides) {
    Object.assign(values, overrides)
  }

  return values
}
