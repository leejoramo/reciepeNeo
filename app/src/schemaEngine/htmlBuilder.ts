/**
 * @file Pre-renders schema-defined fields into semantic Blades CSS HTML strings (`fields[name]`)
 * using compiled Pug widget templates in `src/templates/fields/`.
 */

import path from 'node:path'
import pug from 'pug'
import { getConfig } from '@/config'
import { evaluateFieldAccess } from './fieldAccess'
import type { ContentTypeDefinition, EvaluationContext, WidgetType } from './types'

const FIELDS_DIR = path.resolve(import.meta.dir, '..', 'templates', 'fields')
const widgetCache = new Map<string, pug.compileTemplate>()

const WIDGET_TEMPLATE_MAP: Record<WidgetType, string> = {
  'text': 'textInput.pug',
  'number': 'textInput.pug',
  'email': 'textInput.pug',
  'url': 'textInput.pug',
  'date': 'textInput.pug',
  'textarea': 'textarea.pug',
  'select': 'select.pug',
  'checkbox': 'checkbox.pug',
  'radio': 'radio.pug',
  'hidden': 'hidden.pug',
  'file': 'fileInput.pug',
  'tag-chips': 'tagChips.pug',
  'category-select': 'categorySelect.pug',
  'markdown': 'markdownEditor.pug',
  'tiptap': 'tiptapEditor.pug',
  'image-dropzone': 'imageGallery.pug',
  'image-gallery': 'imageGallery.pug',
  'scale-presets': 'scalePresets.pug',
}

/**
 * Compiles and caches a widget Pug template from `src/templates/fields/`.
 *
 * @param widget - WidgetType key
 * @returns Compiled Pug template function
 */
function getWidgetTemplate(widget: WidgetType): pug.compileTemplate {
  const filename = WIDGET_TEMPLATE_MAP[widget] || 'textInput.pug'
  const fullPath = path.join(FIELDS_DIR, filename)
  const isDev = getConfig().appEnv === 'development'

  let fn = isDev ? undefined : widgetCache.get(fullPath)
  if (!fn) {
    fn = pug.compileFile(fullPath, {
      basedir: FIELDS_DIR,
      cache: !isDev,
    })
    if (!isDev) {
      widgetCache.set(fullPath, fn)
    }
  }
  return fn
}

/**
 * Options for rendering all fields of a ContentTypeDefinition.
 */
export interface RenderSchemaFieldsOptions {
  context: EvaluationContext
  values: Record<string, unknown>
  fieldErrors?: Record<string, string>
  dynamicOptions?: Record<string, string[]>
  extraLocals?: Record<string, Record<string, unknown>>
}

/**
 * Renders every field in `definition.fields` into a map of pre-rendered HTML strings
 * (`fields[fieldName]`). Hidden fields render as empty strings (`''`).
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param options - Rendering context, values, errors, and dynamic options
 * @returns Record mapping field name to rendered HTML string
 */
export function renderSchemaFields(
  definition: ContentTypeDefinition,
  options: RenderSchemaFieldsOptions,
): Record<string, string> {
  const rendered: Record<string, string> = {}

  for (const [name, field] of Object.entries(definition.fields)) {
    const access = evaluateFieldAccess(field, options.context)
    if (!access.visible) {
      rendered[name] = ''
      continue
    }

    const templateFn = getWidgetTemplate(field.widget)
    const id = `field_${name}`
    const mergedOptions = options.dynamicOptions?.[name] ?? field.options ?? []

    rendered[name] = templateFn({
      id,
      name,
      label: field.label,
      hideLabel: ['checkbox', 'radio', 'category-select'].includes(field.widget),
      inputType: ['text', 'number', 'email', 'url', 'date'].includes(field.widget)
        ? field.widget
        : 'text',
      value: options.values[name] ?? '',
      placeholder: field.placeholder,
      helpText: field.helpText,
      rows: field.rows,
      options: mergedOptions,
      datalist: mergedOptions,
      validation: field.validation,
      widgetConfig: field.widgetConfig,
      required: access.required,
      readonly: access.readonly,
      errorText: options.fieldErrors?.[name] || '',
      ...(options.extraLocals?.[name] || {}),
    })
  }

  return rendered
}
