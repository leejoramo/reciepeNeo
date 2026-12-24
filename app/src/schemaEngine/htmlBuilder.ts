/**
 * @file Pre-renders schema-defined fields into semantic Blades CSS HTML strings (`fields[name]`)
 * using compiled Pug widget templates in `src/templates/fields/`.
 */

import path from 'node:path'
import pug from 'pug'
import { getConfig } from '@/config'
import { injectWidgetMetadata } from '@/devtools/core/rendering/pugSourcePlugin'
import {
  createRecipeNeoPugPlugin,
  getRecipeNeoPugPluginConfig,
} from '@/devtools/recipeNeoAdapter'
import { evaluateFieldAccess } from './fieldAccess'
import type { ContentTypeDefinition, EvaluationContext, WidgetType } from './types'
import { getWidgetManifest } from './widgetManifest'

const FIELDS_DIR = path.resolve(import.meta.dir, '..', 'templates', 'fields')
const widgetCache = new Map<string, pug.compileTemplate>()

/**
 * Returns the deduplicated list of browser ES module scripts required by all visible
 * widgets in `definition` (plus the shared `client-validation.js` controller).
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param context - Workflow state & role evaluation context
 * @returns Deduplicated array of static JS paths
 */
export function getSchemaWidgetScripts(
  definition: ContentTypeDefinition,
  context: EvaluationContext,
): string[] {
  const scripts = new Set<string>()
  for (const field of Object.values(definition.fields)) {
    const access = evaluateFieldAccess(field, context)
    if (!access.visible) {
      continue
    }
    const scriptPath = getWidgetManifest(field.widget).script
    if (scriptPath) {
      scripts.add(scriptPath)
    }
  }
  scripts.add('/static/js/client-validation.js')
  return Array.from(scripts)
}

/**
 * Compiles and caches a widget Pug template from `src/templates/fields/`.
 *
 * @param widget - WidgetType key
 * @returns Compiled Pug template function
 */
function getWidgetTemplate(widget: WidgetType): pug.compileTemplate {
  const filename = getWidgetManifest(widget).template
  const fullPath = path.join(FIELDS_DIR, filename)
  const isDev = getConfig().appEnv === 'development'
  const pluginCfg = getRecipeNeoPugPluginConfig()
  const cacheKey = `${fullPath}::cls=${pluginCfg.includeComponentClasses ? 1 : 0}::src=${pluginCfg.includeDevDataSrc ? 1 : 0}`

  let fn = isDev ? undefined : widgetCache.get(cacheKey)
  if (!fn) {
    fn = pug.compileFile(fullPath, {
      basedir: FIELDS_DIR,
      cache: !isDev,
      plugins: [createRecipeNeoPugPlugin()],
    } as pug.Options)
    if (!isDev) {
      widgetCache.set(cacheKey, fn)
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
  const pluginCfg = getRecipeNeoPugPluginConfig()
  const schemaModuleId = definition.metadata?.contentTypeId || definition.id
  const schemaPath =
    schemaModuleId === 'recipe' || definition.id === 'recipes'
      ? 'app/src/modules/recipes/schema.json'
      : `app/src/modules/${schemaModuleId}/schema.json`

  for (const [name, field] of Object.entries(definition.fields)) {
    const access = evaluateFieldAccess(field, options.context)
    if (!access.visible) {
      rendered[name] = ''
      continue
    }

    const manifest = getWidgetManifest(field.widget)
    const templateFn = getWidgetTemplate(field.widget)
    const id = `field_${name}`
    const mergedOptions = options.dynamicOptions?.[name] ?? field.options ?? []

    const rawHtml = templateFn({
      id,
      name,
      label: field.label,
      hideLabel: Boolean(manifest.hideLabel),
      inputType: ['text', 'number', 'email', 'url', 'date'].includes(field.widget)
        ? field.widget
        : 'text',
      value: manifest.serialize(options.values[name] ?? ''),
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

    rendered[name] = injectWidgetMetadata(rawHtml, {
      name,
      widgetType: field.widget,
      classPrefix: pluginCfg.classPrefix,
      schemaPath,
      includeDevAttrs: pluginCfg.includeDevDataSrc,
      includeWidgetClass: pluginCfg.includeComponentClasses,
    })
  }

  return rendered
}
