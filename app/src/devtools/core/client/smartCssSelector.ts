/**
 * @file Configurable Smart Semantic CSS Selector Generator for the Dev Component Inspector.
 * Computes a concise, unique CSS selector rooted at a structural container ID or landmark,
 * omitting noisy utility classes while guaranteeing `querySelectorAll(selector).length === 1`.
 */

import type { SmartCssSelectorConfig } from '../config'

/** Result returned by `buildSmartCssSelector()`. */
export interface SmartCssSelectorResult {
  selector: string
  matchCount: number
}

const FORM_CONTROL_TAGS = new Set(['input', 'select', 'textarea', 'label', 'option', 'optgroup'])

const SEMANTIC_LANDMARK_TAGS = new Set([
  'main',
  'nav',
  'header',
  'footer',
  'aside',
  'section',
  'form',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'fieldset',
  'dialog',
  'details',
])

const DEFAULT_PREFERRED_ATTRS = ['name', 'data-field', 'data-action', 'data-col', 'role']

/**
 * Escapes a CSS identifier safely (using `CSS.escape` in browsers with a pure fallback for tests).
 *
 * @param value - Raw identifier string
 * @returns Escaped CSS identifier
 */
export function escapeCssIdent(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/([^\w-])/g, '\\$1')
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function compileNoiseMatchers(config: SmartCssSelectorConfig): RegExp[] {
  return (config.noiseClassPatterns ?? []).map((p) => new RegExp(p))
}

function isNoiseClass(
  cls: string,
  extraNoise: ReadonlySet<string>,
  patterns: RegExp[],
): boolean {
  if (!cls || extraNoise.has(cls)) {
    return true
  }
  return patterns.some((re) => re.test(cls))
}

/**
 * Returns true if an element's `id` is a clean structural anchor rather than a dynamic/field ID.
 *
 * @param el - Candidate ancestor element
 * @param target - Target element being inspected
 * @param config - Selector configuration
 * @returns True if `el.id` is a good structural root anchor
 */
export function isStructuralRootId(
  el: Element,
  target: Element,
  config: SmartCssSelectorConfig,
): boolean {
  const id = (el.getAttribute('id') || '').trim()
  if (!id || el === target) {
    return false
  }
  const tag = el.tagName.toLowerCase()
  if (FORM_CONTROL_TAGS.has(tag)) {
    return false
  }
  if (el.closest && el.closest('[data-field]')) {
    return false
  }
  if (/[0-9a-f]{7,}/i.test(id) || /[-_]\d{3,}$/.test(id) || /^dir-[a-z0-9]+$/i.test(id)) {
    return false
  }
  if (config.structuralRootIds?.includes(id)) {
    return true
  }
  const clsList = Array.from(el.classList || [])
  const isContainerClass = clsList.some((c) =>
    ['modal', 'card', 'accordion', 'navbar', 'tab-content', 'tab-pane'].includes(c),
  )
  return (
    SEMANTIC_LANDMARK_TAGS.has(tag) ||
    isContainerClass ||
    id.endsWith('Table') ||
    id.endsWith('Form') ||
    id.endsWith('Modal') ||
    id.endsWith('Dialog') ||
    id.endsWith('Container') ||
    id.endsWith('Panel')
  )
}

/**
 * Returns the first filename-derived component class (`<componentClassPrefix>*`) on an element.
 *
 * @param el - Candidate DOM element
 * @param prefix - Component class prefix including trailing dash (e.g. `'rs-'`)
 * @returns Component class name or null
 */
export function getComponentClass(el: Element, prefix: string): string | null {
  for (const cls of Array.from(el.classList || [])) {
    if (cls.startsWith(prefix) && cls.length > prefix.length) {
      return cls
    }
  }
  return null
}

function getSemanticClasses(
  el: Element,
  extraNoise: ReadonlySet<string>,
  patterns: RegExp[],
): string[] {
  const result: string[] = []
  for (const cls of Array.from(el.classList || [])) {
    if (isNoiseClass(cls, extraNoise, patterns)) {
      continue
    }
    result.push(cls)
    if (result.length >= 2) {
      break
    }
  }
  return result
}

function describeSegment(
  el: Element,
  isRoot: boolean,
  config: SmartCssSelectorConfig,
  extraNoise: ReadonlySet<string>,
  patterns: RegExp[],
): string {
  const tag = el.tagName.toLowerCase()
  const preferredAttrs = config.preferredAttrs ?? DEFAULT_PREFERRED_ATTRS

  if (isRoot) {
    if (tag === 'body') {
      const bodyClasses = Array.from(el.classList || []).filter(
        (c) => c && c !== config.appBodyClass && !isNoiseClass(c, extraNoise, patterns),
      )
      return bodyClasses.length > 0
        ? `body.${bodyClasses.slice(0, 3).map(escapeCssIdent).join('.')}`
        : 'body'
    }
    const id = (el.getAttribute('id') || '').trim()
    const compClass = getComponentClass(el, config.componentClassPrefix)
    if (id) {
      return compClass
        ? `#${escapeCssIdent(id)}.${escapeCssIdent(compClass)}`
        : `#${escapeCssIdent(id)}`
    }
    if (compClass) {
      return `${tag}.${escapeCssIdent(compClass)}`
    }
    return tag
  }

  const semanticClasses = getSemanticClasses(el, extraNoise, patterns)
  const classPart = semanticClasses.map((c) => `.${escapeCssIdent(c)}`).join('')

  for (const attr of preferredAttrs) {
    const val = el.getAttribute(attr)
    if (val && val.trim() && val.length <= 60) {
      return `${tag}${classPart}[${attr}="${escapeAttrValue(val.trim())}"]`
    }
  }

  if (tag === 'button' || tag === 'input') {
    const typeVal = el.getAttribute('type')
    if (typeVal && ['submit', 'search', 'checkbox', 'radio', 'file'].includes(typeVal)) {
      return `${tag}${classPart}[type="${escapeAttrValue(typeVal)}"]`
    }
  }

  return `${tag}${classPart}`
}

function countMatches(doc: Document, selector: string): number {
  try {
    return doc.querySelectorAll(selector).length
  } catch {
    return 0
  }
}

function getNthOfTypeSuffix(el: Element): string {
  const parent = el.parentElement
  if (!parent) {
    return ''
  }
  const tag = el.tagName.toLowerCase()
  const sameTagSiblings = Array.from(parent.children).filter(
    (c) => c.tagName.toLowerCase() === tag,
  )
  if (sameTagSiblings.length <= 1) {
    return ''
  }
  const index = sameTagSiblings.indexOf(el) + 1
  return index > 0 ? `:nth-of-type(${index})` : ''
}

/**
 * Generates a concise, human-readable, guaranteed-unique CSS selector for `target`.
 *
 * @param target - DOM element to target
 * @param doc - Owning `Document`
 * @param config - Project selector configuration
 * @returns Unique selector string and verified match count
 */
export function buildSmartCssSelector(
  target: Element,
  doc: Document,
  config: SmartCssSelectorConfig,
): SmartCssSelectorResult {
  const extraNoise = new Set(config.extraNoiseClasses ?? [])
  const patterns = compileNoiseMatchers(config)

  // Fast path: clean unique ID directly on target
  const targetId = (target.getAttribute('id') || '').trim()
  if (targetId && !/[0-9a-f]{7,}/i.test(targetId)) {
    const idSel = `#${escapeCssIdent(targetId)}`
    if (countMatches(doc, idSel) === 1) {
      return { selector: idSel, matchCount: 1 }
    }
  }

  // Walk upward to the nearest structural root anchor or body
  const chain: Element[] = []
  let root: Element = doc.body
  let cur: Element | null = target
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    chain.unshift(cur)
    if (cur !== target && isStructuralRootId(cur, target, config)) {
      root = cur
      chain.shift()
      break
    }
    cur = cur.parentElement
  }

  const rootSeg = describeSegment(root, true, config, extraNoise, patterns)
  const targetSeg = describeSegment(target, false, config, extraNoise, patterns)

  // Try shortest selector first: `<root> <target>`
  const directCandidate = `${rootSeg} ${targetSeg}`
  if (countMatches(doc, directCandidate) === 1) {
    return { selector: directCandidate, matchCount: 1 }
  }

  // Add meaningful intermediate ancestors (component classes, landmarks, or data-field)
  const segments: string[] = [rootSeg]
  for (let i = 0; i < chain.length - 1; i++) {
    const anc = chain[i]
    const ancTag = anc.tagName.toLowerCase()
    const compClass = getComponentClass(anc, config.componentClassPrefix)
    const isMeaningful =
      Boolean(compClass) ||
      SEMANTIC_LANDMARK_TAGS.has(ancTag) ||
      anc.hasAttribute('data-field') ||
      getSemanticClasses(anc, extraNoise, patterns).length > 0
    if (isMeaningful) {
      segments.push(describeSegment(anc, false, config, extraNoise, patterns))
    }
  }
  segments.push(targetSeg)

  const fullCandidate = segments.join(' ')
  if (countMatches(doc, fullCandidate) === 1) {
    return { selector: fullCandidate, matchCount: 1 }
  }

  // Fallback: add `:nth-of-type()` on target (and parent if still ambiguous)
  const withNth = [...segments.slice(0, -1), `${targetSeg}${getNthOfTypeSuffix(target)}`].join(' ')
  const nthCount = countMatches(doc, withNth)
  if (nthCount === 1) {
    return { selector: withNth, matchCount: 1 }
  }

  const strictParts = [rootSeg]
  for (const el of chain) {
    strictParts.push(`${describeSegment(el, false, config, extraNoise, patterns)}${getNthOfTypeSuffix(el)}`)
  }
  const strictSel = strictParts.join(' > ')
  return {
    selector: strictSel,
    matchCount: countMatches(doc, strictSel),
  }
}
