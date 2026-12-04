/**
 * @file Native Bun.markdown renderer with HTML sanitization for XSS safety.
 */

/**
 * Strips dangerous tags, inline event handler attributes, and `javascript:` URIs
 * from rendered HTML while preserving safe semantic Markdown elements and scaling spans.
 *
 * @param html - Raw HTML string
 * @returns Sanitized HTML string
 */
export function sanitizeHtml(html: string): string {
  if (!html) {
    return ''
  }

  return html
    // Remove script, iframe, object, embed, form, style tags and their contents
    .replace(/<(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed|style|meta|link|base)\b[^>]*\/?>/gi, '')
    // Strip inline event handlers (onclick=..., onerror=..., etc.)
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Neutralize javascript: and vbscript: URLs in href/src
    .replace(/\b(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html):[^"']*\2/gi, '$1=$2#$2')
}

/**
 * Renders a Markdown string into sanitized HTML using native `Bun.markdown.html`.
 *
 * @param markdown - Markdown source text
 * @returns Sanitized HTML string
 */
export function renderMarkdownHtml(markdown: string | null | undefined): string {
  if (!markdown || !markdown.trim()) {
    return ''
  }
  const rawHtml = Bun.markdown.html(markdown, {
    tables: true,
    autolinks: true,
    strikethrough: true,
  })
  return sanitizeHtml(rawHtml)
}
