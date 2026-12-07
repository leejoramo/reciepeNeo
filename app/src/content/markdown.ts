/**
 * @file Native Bun.markdown renderer with Bun native `HTMLRewriter` allowlist sanitization.
 */

const DROP_WITH_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'svg',
  'math',
  'template',
  'noscript',
  'meta',
  'link',
  'base',
  'applet',
  'frame',
  'frameset',
  'audio',
  'video',
  'source',
])

const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'ins',
  'mark',
  'small',
  'sub',
  'sup',
  'span',
  'div',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
])

const GLOBAL_ALLOWED_ATTRS = new Set(['class', 'id', 'title', 'lang', 'dir'])

const TAG_ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
  a: new Set(['href', 'rel', 'target']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading']),
  span: new Set(['data-base-amount', 'data-base-unit', 'data-scalable']),
  em: new Set(['data-scalable']),
  th: new Set(['colspan', 'rowspan', 'scope', 'align']),
  td: new Set(['colspan', 'rowspan', 'align']),
  ol: new Set(['start', 'type']),
}

/**
 * Decodes numeric (`&#106;`, `&#x6a;`) and key named HTML entities inside attribute values
 * so scheme validation cannot be bypassed via entity encoding (e.g. `&#x6a;avascript:`).
 *
 * @param input - Raw attribute value from `HTMLRewriter`
 * @returns Entity-decoded string for protocol inspection
 */
function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&colon;?/gi, ':')
    .replace(/&tab;?/gi, '\t')
    .replace(/&newline;?/gi, '\n')
    .replace(/&amp;/gi, '&')
}

/**
 * Validates a URL attribute (`href` or `src`) against safe protocols.
 * Allows relative URLs, fragment links, and `http:` / `https:` (plus `mailto:` for `href`).
 *
 * @param rawUrl - Raw attribute value from `HTMLRewriter`
 * @param allowMailto - Whether `mailto:` is permitted (true for `href`, false for `src`)
 * @returns True if the URL uses a safe protocol or is relative
 */
function isSafeUrl(rawUrl: string, allowMailto: boolean): boolean {
  // Decode HTML entities and strip control characters/whitespace that browsers ignore inside scheme names
  const decoded = decodeHtmlEntities(rawUrl)
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, '')
  if (!compact) {
    return true
  }
  if (
    compact.startsWith('#') ||
    compact.startsWith('/') ||
    compact.startsWith('./') ||
    compact.startsWith('../')
  ) {
    // Reject protocol-relative //evil.com in src/href? Allow only single leading /
    return !compact.startsWith('//')
  }
  const schemeMatch = compact.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
  if (!schemeMatch) {
    // Relative path without leading slash (e.g. "photo.jpg")
    return true
  }
  const scheme = schemeMatch[1].toLowerCase()
  if (scheme === 'http' || scheme === 'https') {
    return true
  }
  if (allowMailto && scheme === 'mailto') {
    return true
  }
  return false
}

/**
 * Sanitizes an HTML string using Bun's native streaming `HTMLRewriter` parser
 * with a strict tag, attribute, and URL-protocol allowlist.
 * Preserves semantic Markdown elements and RecipeMD scaling spans while
 * neutralizing XSS, event handlers (even without whitespace like `<img/onerror=...>`),
 * HTML-entity-encoded `javascript:` URIs, and embedded `<form>`/`<svg>`/`<script>` tags.
 *
 * @param html - Raw HTML string
 * @returns Sanitized HTML string
 */
export function sanitizeHtml(html: string): string {
  if (!html) {
    return ''
  }

  const rewriter = new HTMLRewriter()
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase()

        if (DROP_WITH_CONTENT_TAGS.has(tag)) {
          el.remove()
          return
        }

        if (!ALLOWED_TAGS.has(tag)) {
          el.removeAndKeepContent()
          return
        }

        const tagAttrs = TAG_ALLOWED_ATTRS[tag]
        const attrs = Array.from(el.attributes)
        for (const [rawName, rawValue] of attrs) {
          const name = rawName.toLowerCase()
          const allowed = GLOBAL_ALLOWED_ATTRS.has(name) || Boolean(tagAttrs?.has(name))
          if (!allowed) {
            el.removeAttribute(rawName)
            continue
          }

          if (name === 'href') {
            if (!isSafeUrl(rawValue, true)) {
              el.setAttribute('href', '#')
            }
          } else if (name === 'src') {
            if (!isSafeUrl(rawValue, false)) {
              el.removeAttribute('src')
            }
          }
        }
      },
    })
    .onDocument({
      comments(comment) {
        comment.remove()
      },
    })

  return rewriter.transform(html)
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
