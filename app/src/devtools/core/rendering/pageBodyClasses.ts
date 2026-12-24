/**
 * @file Generic Semantic `<body>` Class Resolver.
 * Computes structured CSS classes on `<body>` from the active request path and optional
 * host classifier so styles, Playwright tests, and the Dev Component Inspector always have
 * consistent page-level context without per-route boilerplate.
 */

import type { PageBodyClassConfig, PageBodyClassInput } from '../config'

/**
 * Sanitizes a URL segment or identifier into a safe CSS class token.
 *
 * @param raw - Raw segment string
 * @returns Sanitized CSS class token (or empty string if invalid)
 */
export function sanitizeClassToken(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Extracts a normalized application-relative pathname from a full URL or path,
 * stripping query strings, hash fragments, and the configured `baseURL` prefix.
 *
 * @param rawUrl - Full request URL or pathname
 * @param baseURL - Optional URL prefix (e.g. `'/recipeNeo'`)
 * @returns Normalized pathname starting with `/`
 */
export function extractNormalizedRequestPath(rawUrl: string | undefined, baseURL = ''): string {
  if (!rawUrl) {
    return ''
  }
  let pathname = rawUrl
  try {
    if (/^https?:\/\//i.test(rawUrl)) {
      pathname = new URL(rawUrl).pathname
    } else {
      pathname = rawUrl.split('?')[0].split('#')[0]
    }
  } catch {
    pathname = rawUrl.split('?')[0].split('#')[0]
  }

  const cleanPrefix = baseURL.replace(/\/+$/, '')
  if (cleanPrefix && pathname.startsWith(cleanPrefix)) {
    const remainder = pathname.slice(cleanPrefix.length)
    pathname = remainder.startsWith('/') || remainder === '' ? remainder : pathname
  }

  return pathname || '/'
}

/**
 * Computes a space-delimited, deduplicated semantic `<body>` class list.
 *
 * @param input - Request path, status code, print flag, and optional host context
 * @param config - Host body-class configuration
 * @returns Space-delimited CSS class string for `<body>`
 */
export function computePageBodyClasses(
  input: PageBodyClassInput,
  config: PageBodyClassConfig,
): string {
  const classes: string[] = []
  const add = (cls: string): void => {
    const clean = sanitizeClassToken(cls)
    if (clean && !classes.includes(clean)) {
      classes.push(clean)
    }
  }

  add(config.appClass)

  const normalizedPath = input.requestPath
    ? extractNormalizedRequestPath(input.requestPath, input.baseURL || '')
    : ''
  const segments = normalizedPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)

  const numericStatus = Number(input.statusCode)
  if (Number.isInteger(numericStatus) && numericStatus >= 400) {
    add('page-error')
    add(`error-${numericStatus}`)
  } else if (config.classifyPath) {
    for (const cls of config.classifyPath(segments, input)) {
      add(cls)
    }
  } else if (segments.length === 0) {
    add('page-home')
  } else {
    const section = segments[0].toLowerCase()
    add(section)
    add(`page-${section}`)
    if (segments.length >= 2) {
      const subSlug = segments
        .slice(1)
        .filter((seg) => !/^\d+$/.test(seg))
        .join('-')
      if (subSlug) {
        add(subSlug)
      }
    }
  }

  if (input.isPrintMode) {
    add('mode-print')
  }

  return classes.join(' ')
}
