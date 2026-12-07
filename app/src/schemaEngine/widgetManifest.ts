/**
 * @file Unified Widget Manifest registry (`WIDGET_MANIFEST`).
 * Single source of truth pairing each `WidgetType` with its Pug template, optional
 * browser ES module script, label behavior, and value normalization/serialization.
 */

import type { FieldDataType, WidgetType } from './types'

/** Declarative manifest entry for a single schema-engine field widget. */
export interface WidgetManifestEntry {
  template: string
  script?: string
  hideLabel?: boolean
  nonScalar?: boolean
  normalize: (raw: unknown, fieldType: FieldDataType) => unknown
  serialize: (value: unknown) => string
}

function normalizeString(raw: unknown): string {
  return raw === undefined || raw === null ? '' : String(raw)
}

function normalizeBoolean(raw: unknown): boolean {
  return raw === true || raw === 'true' || raw === 'on' || raw === '1'
}

function normalizeStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim()).filter(Boolean)
  }
  return String(raw ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
}

function serializeDefault(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean).join(', ')
  }
  return value === undefined || value === null ? '' : String(value)
}

const SCALAR_TEXT: WidgetManifestEntry = {
  template: 'textInput.pug',
  normalize: (raw, type) => (type === 'string[]' ? normalizeStringList(raw) : normalizeString(raw)),
  serialize: serializeDefault,
}

/**
 * Canonical registry of all schema field widgets.
 */
export const WIDGET_MANIFEST: Record<WidgetType, WidgetManifestEntry> = {
  'text': SCALAR_TEXT,
  'number': SCALAR_TEXT,
  'email': SCALAR_TEXT,
  'url': SCALAR_TEXT,
  'date': SCALAR_TEXT,
  'textarea': {
    template: 'textarea.pug',
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'select': {
    template: 'select.pug',
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'checkbox': {
    template: 'checkbox.pug',
    hideLabel: true,
    normalize: normalizeBoolean,
    serialize: (val) => (normalizeBoolean(val) ? 'true' : ''),
  },
  'radio': {
    template: 'radio.pug',
    hideLabel: true,
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'hidden': {
    template: 'hidden.pug',
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'file': {
    template: 'fileInput.pug',
    nonScalar: true,
    normalize: (raw) => raw,
    serialize: serializeDefault,
  },
  'tag-chips': {
    template: 'tagChips.pug',
    script: '/static/js/tag-chips-editor.js',
    normalize: (raw, type) => (type === 'string[]' ? normalizeStringList(raw) : normalizeString(raw)),
    serialize: serializeDefault,
  },
  'category-select': {
    template: 'categorySelect.pug',
    hideLabel: true,
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'markdown': {
    template: 'markdownEditor.pug',
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'tiptap': {
    template: 'tiptapEditor.pug',
    script: '/static/js/tiptap-editor.js',
    normalize: normalizeString,
    serialize: serializeDefault,
  },
  'image-dropzone': {
    template: 'imageGallery.pug',
    script: '/static/js/image-gallery-editor.js',
    nonScalar: true,
    normalize: (raw) => raw,
    serialize: serializeDefault,
  },
  'image-gallery': {
    template: 'imageGallery.pug',
    script: '/static/js/image-gallery-editor.js',
    nonScalar: true,
    normalize: (raw) => raw,
    serialize: serializeDefault,
  },
  'scale-presets': {
    template: 'scalePresets.pug',
    script: '/static/js/scale-presets-editor.js',
    normalize: normalizeString,
    serialize: serializeDefault,
  },
}

/**
 * Looks up the manifest entry for a given `WidgetType`, falling back safely to `text`.
 *
 * @param widget - Schema widget key
 * @returns WidgetManifestEntry
 */
export function getWidgetManifest(widget: WidgetType): WidgetManifestEntry {
  return WIDGET_MANIFEST[widget] ?? WIDGET_MANIFEST.text
}
