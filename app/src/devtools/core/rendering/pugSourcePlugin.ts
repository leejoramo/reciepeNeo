/**
 * @file Generic Compile-Time Pug AST Component-Class & Source-Annotation Plugin.
 *
 * Walks loaded Pug AST trees (`postLoad`) and injects:
 * - Filename-derived `<classPrefix>-*` component classes on boundary roots (dev + prod)
 * - Dev-only `data-src="<repo-rel-path>:<line>"` attributes on boundary roots and key semantic tags
 *
 * Also provides `injectWidgetMetadata()` for schema-rendered field wrappers (handles `extends wrap_field`).
 */

import path from 'node:path'
import type { PugSourcePluginConfig } from '../config'

const SKIPPED_TAGS = new Set([
  'html',
  'head',
  'meta',
  'link',
  'title',
  'script',
  'style',
  'base',
  'noscript',
  'br',
  'hr',
  'wbr',
  'option',
  'optgroup',
])

const KEY_SEMANTIC_TAGS = new Set([
  'nav',
  'header',
  'footer',
  'main',
  'section',
  'aside',
  'form',
  'table',
  'button',
  'a',
  'details',
  'fieldset',
  'dialog',
])

const DEFAULT_KEY_COMPONENT_CLASSES = new Set([
  'card',
  'modal',
  'alert',
  'accordion',
  'field-wrapper',
  'flash-banner',
  'workflow-badge',
  'editorial-bar',
])

interface PugAttr {
  name: string
  val: string | boolean
  mustEscape: boolean
}

interface PugAstNode {
  type: string
  name?: string
  filename?: string
  line?: number
  attrs?: PugAttr[]
  nodes?: PugAstNode[]
  block?: PugAstNode | null
  consequent?: PugAstNode | null
  alternate?: PugAstNode | null
  file?: { ast?: PugAstNode }
}

/**
 * Returns true when compile-time Pug component classes should be emitted.
 * Disabled only when `DISABLE_PUG_SOURCE_ANNOTATIONS=true`.
 *
 * @param env - Environment variables map
 * @returns True unless explicitly disabled
 */
export function isPugComponentClassEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.DISABLE_PUG_SOURCE_ANNOTATIONS !== 'true'
}

/**
 * Normalizes an absolute Pug template filename into a clean repo-relative POSIX path.
 *
 * @param filename - Absolute or relative template path from Pug AST
 * @param repoRoot - Repository root directory
 * @returns Repo-relative POSIX path (e.g. `app/src/templates/layout.pug`)
 */
export function normalizePugSourcePath(filename: string, repoRoot: string): string {
  const rel = path.relative(repoRoot, filename)
  const posix = rel.split(path.sep).join('/')
  if (posix.startsWith('..') || path.isAbsolute(posix)) {
    return path.basename(filename)
  }
  return posix
}

/**
 * Derives a concise, unique `<classPrefix>-*` CSS component class name from a `.pug` path.
 *
 * @param filename - Absolute or repo-relative `.pug` path
 * @param config - Plugin configuration containing `repoRoot` and `classPrefix`
 * @returns Valid CSS class name prefixed with `${config.classPrefix}-`
 */
export function deriveComponentClassName(
  filename: string,
  config: Pick<
    PugSourcePluginConfig,
    'repoRoot' | 'classPrefix' | 'stripPathPrefix' | 'widgetDirPrefix' | 'widgetTemplateNames'
  >,
): string {
  const prefix = (config.classPrefix || 'dt').replace(/[^a-zA-Z0-9_-]/g, '') || 'dt'
  const stripPrefix = config.stripPathPrefix ?? 'app/src/'
  const widgetDir = config.widgetDirPrefix ?? 'templates/fields/'
  const widgetNames = new Set(config.widgetTemplateNames ?? [])

  const rel = normalizePugSourcePath(filename, config.repoRoot)
  const withoutExt = rel.replace(/\.pug$/i, '')
  const trimmed = stripPrefix && withoutExt.startsWith(stripPrefix)
    ? withoutExt.slice(stripPrefix.length)
    : withoutExt

  let slug = trimmed
  if (trimmed.startsWith('templates/components/')) {
    slug = trimmed.slice('templates/components/'.length)
  } else if (widgetDir && widgetNames.size === 0 && trimmed.startsWith(widgetDir)) {
    slug = `widget-${trimmed.slice(widgetDir.length)}`
  } else if (trimmed.startsWith('templates/')) {
    const base = trimmed.slice('templates/'.length)
    slug = widgetNames.has(base) ? `widget-${base}` : base
  } else if (trimmed.startsWith('views/')) {
    slug = trimmed.slice('views/'.length)
  } else if (trimmed.startsWith('modules/')) {
    slug = trimmed.slice('modules/'.length)
  } else if (trimmed.startsWith('forms/')) {
    slug = trimmed.slice('forms/'.length)
  }

  const sanitized = slug
    .replace(/[/_]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

  return `${prefix}-${sanitized || 'component'}`
}

function hasKeyComponentClass(node: PugAstNode, keyClasses: ReadonlySet<string>): boolean {
  if (!Array.isArray(node.attrs)) {
    return false
  }
  for (const attr of node.attrs) {
    if (attr.name !== 'class' || typeof attr.val !== 'string') {
      continue
    }
    const raw = attr.val.replace(/^['"]|['"]$/g, '')
    for (const cls of raw.split(/\s+/)) {
      if (keyClasses.has(cls)) {
        return true
      }
    }
  }
  return false
}

function attachDataSrcAttr(node: PugAstNode, repoRoot: string): void {
  if (!node.filename || !node.line || !node.name) {
    return
  }
  const tagName = node.name.toLowerCase()
  if (SKIPPED_TAGS.has(tagName)) {
    return
  }
  if (!Array.isArray(node.attrs)) {
    node.attrs = []
  }
  if (node.attrs.some((a) => a.name === 'data-src')) {
    return
  }
  const relPath = normalizePugSourcePath(node.filename, repoRoot)
  node.attrs.push({
    name: 'data-src',
    val: JSON.stringify(`${relPath}:${node.line}`),
    mustEscape: false,
  })
}

function attachComponentClassAttr(node: PugAstNode, config: PugSourcePluginConfig): void {
  if (!node.filename || !node.name) {
    return
  }
  const tagName = node.name.toLowerCase()
  if (SKIPPED_TAGS.has(tagName) || tagName === 'body') {
    return
  }
  if (!Array.isArray(node.attrs)) {
    node.attrs = []
  }
  const compClass = deriveComponentClassName(node.filename, config)
  const alreadyHas = node.attrs.some(
    (a) =>
      a.name === 'class' &&
      typeof a.val === 'string' &&
      a.val
        .replace(/^['"]|['"]$/g, '')
        .split(/\s+/)
        .includes(compClass),
  )
  if (alreadyHas) {
    return
  }
  node.attrs.push({
    name: 'class',
    val: JSON.stringify(compClass),
    mustEscape: false,
  })
}

function walkAst(
  node: PugAstNode | null | undefined,
  config: PugSourcePluginConfig,
  keyClasses: ReadonlySet<string>,
  parentFilename: string | undefined,
  isBoundaryRoot: boolean,
): void {
  if (!node || typeof node !== 'object') {
    return
  }

  const currentFilename = node.filename || parentFilename
  const fileChanged =
    Boolean(node.filename) && Boolean(parentFilename) && node.filename !== parentFilename

  if (node.type === 'Tag') {
    const tagName = (node.name || '').toLowerCase()
    const isComponentBoundary = isBoundaryRoot || fileChanged

    if (config.includeComponentClasses && isComponentBoundary) {
      attachComponentClassAttr(node, config)
    }

    if (config.includeDevDataSrc) {
      const shouldAnnotate =
        isComponentBoundary ||
        KEY_SEMANTIC_TAGS.has(tagName) ||
        hasKeyComponentClass(node, keyClasses)
      if (shouldAnnotate) {
        attachDataSrcAttr(node, config.repoRoot)
      }
    }

    if (node.block) {
      walkAst(node.block, config, keyClasses, currentFilename, false)
    }
    return
  }

  if (node.type === 'Block' || node.type === 'NamedBlock') {
    const childIsRoot = isBoundaryRoot || fileChanged || node.type === 'NamedBlock'
    let annotatedFirstTag = false
    for (const child of node.nodes || []) {
      const markRoot = childIsRoot && !annotatedFirstTag && child.type === 'Tag'
      if (markRoot) {
        annotatedFirstTag = true
      }
      walkAst(child, config, keyClasses, currentFilename, markRoot)
    }
    return
  }

  if (node.type === 'Include' || node.type === 'Extends') {
    if (node.file?.ast) {
      walkAst(node.file.ast, config, keyClasses, currentFilename, true)
    }
    if (node.block) {
      walkAst(node.block, config, keyClasses, currentFilename, true)
    }
    return
  }

  if (node.type === 'Mixin') {
    if (node.block) {
      walkAst(node.block, config, keyClasses, currentFilename, true)
    }
    return
  }

  if (node.type === 'Conditional') {
    walkAst(node.consequent, config, keyClasses, currentFilename, isBoundaryRoot)
    walkAst(node.alternate, config, keyClasses, currentFilename, isBoundaryRoot)
    return
  }

  if (node.block) {
    walkAst(node.block, config, keyClasses, currentFilename, isBoundaryRoot)
  }
  if (node.alternate) {
    walkAst(node.alternate, config, keyClasses, currentFilename, isBoundaryRoot)
  }
  if (Array.isArray(node.nodes)) {
    for (const child of node.nodes) {
      walkAst(child, config, keyClasses, currentFilename, isBoundaryRoot)
    }
  }
}

/**
 * Creates a PugJS compile-time plugin that injects `<classPrefix>-*` component classes
 * on boundary roots (dev + prod) and optional dev-only `data-src="<relPath>:<line>"`.
 *
 * @param config - Plugin configuration
 * @returns PugJS plugin object implementing `postLoad`
 */
export function createPugSourcePlugin(config: PugSourcePluginConfig): {
  postLoad: (ast: PugAstNode) => PugAstNode
} {
  const keyClasses = new Set([
    ...DEFAULT_KEY_COMPONENT_CLASSES,
    ...(config.keyComponentClasses ?? []),
  ])
  return {
    postLoad(ast: PugAstNode): PugAstNode {
      walkAst(ast, config, keyClasses, undefined, true)
      return ast
    },
  }
}

/** Metadata injected onto the root element of a rendered schema widget. */
export interface WidgetMetadataOptions {
  /** Schema field key (e.g. `'ingredients'`). */
  name: string
  /** Widget type ID (e.g. `'tiptap'`, `'text'`). */
  widgetType: string
  /** Component class prefix (e.g. `'rs'`). */
  classPrefix: string
  /** Optional repo-relative `schema.json` path. */
  schemaPath?: string | null
  /** Emit dev-only `data-field`, `data-widget`, `data-schema` attributes. */
  includeDevAttrs: boolean
  /** Append `<classPrefix>-widget-<widgetType>` class on the outer root element. */
  includeWidgetClass: boolean
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Injects `<classPrefix>-widget-<widgetType>` (handling templates that use `extends wrap_field`)
 * and optional dev-only `data-field`, `data-widget`, and `data-schema` attributes onto the
 * root HTML tag of a rendered schema widget.
 *
 * @param html - Rendered widget HTML string
 * @param meta - Widget metadata and emission flags
 * @returns Annotated HTML string
 */
export function injectWidgetMetadata(html: string, meta: WidgetMetadataOptions): string {
  if (!html || (!meta.includeDevAttrs && !meta.includeWidgetClass)) {
    return html
  }

  const tagMatch = html.match(/^(\s*)<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)(\/?>)/)
  if (!tagMatch) {
    return html
  }

  const leadingWs = tagMatch[1]
  const tagName = tagMatch[2]
  let attrs = tagMatch[3]
  const closeBracket = tagMatch[4]

  if (meta.includeWidgetClass) {
    const safeWidget = meta.widgetType.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase()
    const widgetClass = `${meta.classPrefix}-widget-${safeWidget}`
    const classDouble = attrs.match(/\bclass="([^"]*)"/)
    const classSingle = attrs.match(/\bclass='([^']*)'/)
    if (classDouble) {
      const existing = classDouble[1].split(/\s+/).filter(Boolean)
      if (!existing.includes(widgetClass)) {
        attrs = attrs.replace(classDouble[0], `class="${escapeAttr([...existing, widgetClass].join(' '))}"`)
      }
    } else if (classSingle) {
      const existing = classSingle[1].split(/\s+/).filter(Boolean)
      if (!existing.includes(widgetClass)) {
        attrs = attrs.replace(classSingle[0], `class="${escapeAttr([...existing, widgetClass].join(' '))}"`)
      }
    } else {
      attrs += ` class="${escapeAttr(widgetClass)}"`
    }
  }

  if (meta.includeDevAttrs) {
    const devAttrs: string[] = []
    if (!/\bdata-field=/.test(attrs)) {
      devAttrs.push(`data-field="${escapeAttr(meta.name)}"`)
    }
    if (!/\bdata-widget=/.test(attrs)) {
      devAttrs.push(`data-widget="${escapeAttr(meta.widgetType)}"`)
    }
    if (meta.schemaPath && !/\bdata-schema=/.test(attrs)) {
      devAttrs.push(`data-schema="${escapeAttr(meta.schemaPath)}"`)
    }
    if (devAttrs.length > 0) {
      attrs += ` ${devAttrs.join(' ')}`
    }
  }

  return `${leadingWs}<${tagName}${attrs}${closeBracket}${html.slice(tagMatch[0].length)}`
}
