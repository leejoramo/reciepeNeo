/**
 * @file Shared YAML frontmatter parsing and serialization helpers for Markdown CMS content.
 */

/**
 * Result of splitting a Markdown document into frontmatter metadata and body.
 */
export interface ParsedFrontmatterDocument {
  data: Record<string, unknown>
  content: string
  hasFrontmatter: boolean
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

/**
 * Splits a Markdown document into parsed YAML frontmatter metadata and Markdown body.
 * Uses Bun's native `Bun.YAML.parse` with a safe line-based fallback for malformed YAML.
 *
 * @param raw - Raw Markdown file contents
 * @returns ParsedFrontmatterDocument with metadata object and remaining body
 */
export function parseFrontmatter(raw: string): ParsedFrontmatterDocument {
  const normalized = raw.replace(/^\uFEFF/, '')
  const match = normalized.match(FRONTMATTER_REGEX)
  if (!match) {
    return {
      data: {},
      content: normalized,
      hasFrontmatter: false,
    }
  }

  const yamlBlock = match[1]
  const body = normalized.slice(match[0].length)
  let data: Record<string, unknown> = {}

  try {
    const parsed = Bun.YAML.parse(yamlBlock)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>
    }
  } catch {
    // Fallback for simple key: value lines if YAML contains unquoted special chars
    for (const line of yamlBlock.split(/\r?\n/)) {
      const idx = line.indexOf(':')
      if (idx > 0) {
        const key = line.slice(0, idx).trim()
        const value = line.slice(idx + 1).trim()
        if (key) {
          data[key] = value
        }
      }
    }
  }

  return {
    data,
    content: body,
    hasFrontmatter: true,
  }
}

/**
 * Formats a scalar value safely for YAML frontmatter output.
 *
 * @param value - Scalar string, number, or boolean
 * @returns YAML-safe value string
 */
function formatYamlScalar(value: string | number | boolean): string {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  const str = value.trim()
  if (/[:#[\]{}&*!|>'"%@`]/.test(str) || str.startsWith('-') || str === '') {
    return JSON.stringify(str)
  }
  return str
}

/**
 * Serializes metadata and a Markdown body into a canonical frontmatter Markdown document.
 *
 * @param data - Key/value frontmatter map (undefined/empty entries are omitted)
 * @param body - Markdown body string
 * @returns Complete Markdown file contents
 */
export function stringifyFrontmatter(data: Record<string, unknown>, body: string): string {
  const lines: string[] = []
  for (const [key, rawVal] of Object.entries(data)) {
    if (rawVal === undefined || rawVal === null || rawVal === '') {
      continue
    }
    if (Array.isArray(rawVal)) {
      const cleaned = rawVal.map((v) => String(v).trim()).filter(Boolean)
      if (cleaned.length > 0) {
        lines.push(`${key}: ${cleaned.join(', ')}`)
      }
      continue
    }
    if (typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean') {
      lines.push(`${key}: ${formatYamlScalar(rawVal)}`)
    }
  }

  const trimmedBody = body.replace(/^\r?\n+/, '')
  if (lines.length === 0) {
    return trimmedBody
  }
  return `---\n${lines.join('\n')}\n---\n\n${trimmedBody}`
}
