/**
 * @file Generic, lossless Markdown Document Store driven by `schema.json` storage declarations.
 * Preserves unknown YAML frontmatter keys and unknown `##` sections verbatim on round-trip
 * so hand-edited Git content is never lost when saving through the Web UI or REST API.
 */

import { createHash } from 'node:crypto'
import { parseFrontmatter, stringifyFrontmatter } from '@/content/frontmatter'
import type { ContentTypeDefinition } from '@/schemaEngine/types'

/** Parsed `##` section entry preserving original heading casing and body text. */
export interface MarkdownSectionEntry {
  heading: string
  key: string
  body: string
}

/** Lossless parsed representation of a Markdown document with YAML frontmatter and `##` sections. */
export interface ParsedMarkdownDocument {
  title: string
  frontmatter: Record<string, unknown>
  preamble: string
  sections: MarkdownSectionEntry[]
  revision: string
}

/**
 * Computes a short deterministic SHA-256 content revision token for optimistic concurrency control.
 *
 * @param rawContent - Raw Markdown file contents
 * @returns 16-character lowercase hex digest
 */
export function computeDocumentRevision(rawContent: string): string {
  return createHash('sha256').update(rawContent, 'utf-8').digest('hex').slice(0, 16)
}

/**
 * Parses a Markdown document into frontmatter, H1 title, preamble, and ordered `##` sections.
 *
 * @param rawContent - Raw `.md` file text
 * @returns Lossless ParsedMarkdownDocument
 */
export function parseMarkdownDocument(rawContent: string): ParsedMarkdownDocument {
  const { data, content } = parseFrontmatter(rawContent)
  let title = typeof data.title === 'string' ? data.title.trim() : ''
  const preambleLines: string[] = []
  const sections: MarkdownSectionEntry[] = []
  let current: { heading: string; key: string; lines: string[] } | null = null

  for (const line of content.split(/\r?\n/)) {
    if (!current && !title) {
      const h1 = line.match(/^#\s+(.+)$/)
      if (h1) {
        title = h1[1].trim()
        continue
      }
    }

    const h2 = line.match(/^##\s+(.+)$/)
    if (h2) {
      if (current) {
        sections.push({
          heading: current.heading,
          key: current.key,
          body: current.lines.join('\n').trim(),
        })
      }
      const heading = h2[1].trim()
      current = { heading, key: heading.toLowerCase(), lines: [] }
      continue
    }

    if (current) {
      current.lines.push(line)
    } else {
      preambleLines.push(line)
    }
  }

  if (current) {
    sections.push({
      heading: current.heading,
      key: current.key,
      body: current.lines.join('\n').trim(),
    })
  }

  return {
    title,
    frontmatter: data,
    preamble: preambleLines.join('\n').trim(),
    sections,
    revision: computeDocumentRevision(rawContent),
  }
}

/**
 * Reads a Markdown document into schema field values using `definition.fields` storage roles.
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param rawContent - Raw `.md` file contents
 * @returns Extracted field values, lossless extras, and content revision
 */
export function readMarkdownDocument(
  definition: ContentTypeDefinition,
  rawContent: string,
): {
  values: Record<string, unknown>
  extraFrontmatter: Record<string, unknown>
  extraSections: MarkdownSectionEntry[]
  revision: string
} {
  const parsed = parseMarkdownDocument(rawContent)
  const values: Record<string, unknown> = {}
  const knownFrontmatterKeys = new Set<string>(['status', 'author'])
  const knownSectionKeys = new Set<string>(['images'])

  const sectionByKey = new Map(parsed.sections.map((s) => [s.key, s.body]))

  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.storage === 'title') {
      values[name] = parsed.title
    } else if (field.storage === 'frontmatter') {
      const fmKey = field.frontmatterKey || name
      knownFrontmatterKeys.add(fmKey)
      const rawVal = parsed.frontmatter[fmKey]
      if (Array.isArray(rawVal)) {
        values[name] = rawVal.map((v) => String(v)).join(', ')
      } else {
        values[name] = rawVal === undefined || rawVal === null ? '' : String(rawVal)
      }
    } else if (field.storage === 'section') {
      const heading = (field.sectionHeading || field.label || name).toLowerCase()
      knownSectionKeys.add(heading)
      values[name] = sectionByKey.get(heading) ?? ''
    }
  }

  const extraFrontmatter: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(parsed.frontmatter)) {
    if (!knownFrontmatterKeys.has(k)) {
      extraFrontmatter[k] = v
    }
  }

  const extraSections = parsed.sections.filter((s) => !knownSectionKeys.has(s.key))

  return {
    values,
    extraFrontmatter,
    extraSections,
    revision: parsed.revision,
  }
}

/**
 * Serializes schema-defined field values into canonical Markdown while preserving any
 * unknown frontmatter keys and unknown `##` sections from `originalRaw` verbatim.
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param values - Normalized field values map
 * @param options - Optional originalRaw, workflow status, author, and imagesMarkdown
 * @returns Canonical lossless Markdown string
 */
export function writeMarkdownDocument(
  definition: ContentTypeDefinition,
  values: Record<string, unknown>,
  options: {
    originalRaw?: string
    status?: string
    author?: string
    imagesMarkdown?: string
    extraFrontmatter?: Record<string, unknown>
  } = {},
): string {
  const existing = options.originalRaw ? readMarkdownDocument(definition, options.originalRaw) : null

  const frontmatterData: Record<string, unknown> = {
    ...(existing?.extraFrontmatter || {}),
    ...(options.extraFrontmatter || {}),
    status: (options.status || definition.metadata.defaultStatus || 'Draft').trim().toLowerCase(),
  }
  if (options.author && options.author.trim()) {
    frontmatterData.author = options.author.trim()
  }

  let title = 'Untitled'
  const sections: string[] = []

  for (const [name, field] of Object.entries(definition.fields)) {
    const val = values[name]
    if (field.storage === 'title') {
      const t = String(val ?? '').trim()
      if (t) {
        title = t
      }
    } else if (field.storage === 'frontmatter') {
      const fmKey = field.frontmatterKey || name
      if (field.type === 'string[]') {
        const list = Array.isArray(val)
          ? val.map((v) => String(v).trim()).filter(Boolean)
          : String(val ?? '')
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
        if (list.length > 0) {
          frontmatterData[fmKey] = list
        }
      } else {
        const str = String(val ?? '').trim()
        if (str) {
          frontmatterData[fmKey] = str
        }
      }
    } else if (field.storage === 'section') {
      const heading = field.sectionHeading || field.label || name
      const body = String(val ?? '').trim()
      if (body) {
        sections.push(`## ${heading}\n\n${body}`)
      }
    }
  }

  // Preserve any hand-authored extra `##` sections (e.g. `## Notes`, `## Source`) verbatim
  if (existing && existing.extraSections.length > 0) {
    for (const extra of existing.extraSections) {
      if (extra.body) {
        sections.push(`## ${extra.heading}\n\n${extra.body}`)
      }
    }
  }

  if (options.imagesMarkdown && options.imagesMarkdown.trim()) {
    sections.push(`## Images\n\n${options.imagesMarkdown.trim()}`)
  }

  const body = [`# ${title}`, ...sections].join('\n\n')
  return `${stringifyFrontmatter(frontmatterData, body)}\n`
}
