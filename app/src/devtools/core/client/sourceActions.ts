/**
 * @file Shared DOM Source-Annotation Parsing & Host Editor Bridge Actions.
 * Reused identically by both the Dev Component Inspector and the Visual A11y Inspector tabs.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'
import { devtoolsFetch, escapeHtml } from './runtimeClient'

/** Parsed `data-src="<file>:<line>"` descriptor. */
export interface ParsedSource {
  file: string
  line: number
  raw: string
}

/** Combined source & schema metadata extracted for an inspected element. */
export interface ElementSourceInfo {
  src: ParsedSource | null
  fieldKey: string
  widgetType: string
  schemaPath: string
  ancestors: Array<{ el: HTMLElement; src: ParsedSource }>
}

/**
 * Parses a `data-src` attribute value (`path/to/file.pug:42`).
 *
 * @param raw - Raw `data-src` string
 * @returns Parsed `ParsedSource` or null
 */
export function parseDataSrc(raw: string | null): ParsedSource | null {
  if (!raw) {
    return null
  }
  const lastColon = raw.lastIndexOf(':')
  if (lastColon <= 0) {
    return { file: raw, line: 1, raw }
  }
  const file = raw.slice(0, lastColon)
  const line = Number.parseInt(raw.slice(lastColon + 1), 10)
  return {
    file,
    line: Number.isInteger(line) && line > 0 ? line : 1,
    raw,
  }
}

/**
 * Extracts template source, schema metadata, and ancestor component chain for any element.
 *
 * @param el - Target DOM element
 * @returns `ElementSourceInfo` descriptor
 */
export function extractElementSource(el: HTMLElement | null): ElementSourceInfo {
  if (!el) {
    return { src: null, fieldKey: '', widgetType: '', schemaPath: '', ancestors: [] }
  }
  const srcHost = el.closest('[data-src]') as HTMLElement | null
  const src = parseDataSrc(srcHost?.getAttribute('data-src') || null)
  const fieldEl = el.closest('[data-field]') as HTMLElement | null
  const fieldKey = fieldEl?.getAttribute('data-field') || ''
  const widgetType = fieldEl?.getAttribute('data-widget') || ''
  const schemaPath = fieldEl?.getAttribute('data-schema') || ''

  const ancestors: Array<{ el: HTMLElement; src: ParsedSource }> = []
  const seen = new Set<string>()
  let cur: HTMLElement | null = el
  while (cur && cur !== document.body) {
    const parsed = parseDataSrc(cur.getAttribute('data-src'))
    if (parsed && !seen.has(parsed.raw)) {
      seen.add(parsed.raw)
      ancestors.push({ el: cur, src: parsed })
    }
    cur = cur.parentElement
  }

  return { src, fieldKey, widgetType, schemaPath, ancestors }
}

/**
 * Dispatches an `open` request to the dev-only Host Editor Bridge API.
 *
 * @param config - Runtime config
 * @param payload - `{ file, line, fieldKey }` target
 * @param toast - Shared dock status callback
 * @returns Promise that resolves once the bridge request finishes
 */
export async function openInEditor(
  config: DevtoolsClientRuntimeConfig,
  payload: { file: string; line: number; fieldKey?: string },
  toast: (msg: string, isError?: boolean) => void,
): Promise<void> {
  toast(`Opening ${payload.file}${payload.fieldKey ? ` (${payload.fieldKey})` : `:${payload.line}`}...`)
  const res = await devtoolsFetch<{
    ok?: boolean
    file?: string
    line?: number
    connectedBridges?: number
    openedDirectly?: boolean
    error?: string
  }>(config, `${config.bridgeEndpoint}/open`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })

  if (!res.ok || !res.data?.ok) {
    toast(res.data?.error || res.error || 'Failed to open file', true)
    return
  }

  const resolved = `${res.data.file || payload.file}:${res.data.line || payload.line}`
  if (res.data.openedDirectly) {
    toast(`Opened ${resolved} directly on host.`)
  } else if ((res.data.connectedBridges || 0) > 0) {
    toast(`Opened ${resolved} in host editor.`)
  } else {
    toast(`Queued ${resolved} — run ${config.bridgeHelpCommand} on host.`, true)
  }
}

/**
 * Renders HTML markup for shared source action buttons (`Open .pug`, `Open schema.json`, `Copy Path`, `zed://`).
 *
 * @param info - Extracted element source descriptor
 * @param repoRoot - Optional host repo root for `zed://` URI generation
 * @param includeCopyPath - Whether to include a Copy Path button
 * @returns HTML string containing the action buttons
 */
export function renderSourceActionButtonsHtml(
  info: ElementSourceInfo,
  repoRoot: string,
  includeCopyPath = true,
): string {
  const buttons: string[] = []
  if (info.src) {
    buttons.push('<button type="button" class="dt-btn dt-btn-primary" data-dt-action="open-pug">Open .pug</button>')
  }
  if (info.schemaPath) {
    buttons.push('<button type="button" class="dt-btn" data-dt-action="open-schema">Open schema.json</button>')
  }
  if (includeCopyPath && info.src) {
    buttons.push('<button type="button" class="dt-btn" data-dt-action="copy-src">Copy Path</button>')
  }
  if (info.src && repoRoot) {
    const zedHref = `zed://file/${repoRoot.replace(/\/+$/, '')}/${info.src.file}:${info.src.line}`
    buttons.push(`<a class="dt-btn" href="${escapeHtml(zedHref)}">zed://</a>`)
  }
  return buttons.join('')
}

/**
 * Wires click listeners onto buttons rendered by `renderSourceActionButtonsHtml()`.
 *
 * @param container - Container element holding the buttons
 * @param info - Extracted element source descriptor
 * @param config - Runtime config
 * @param toast - Shared dock status callback
 */
export function bindSourceActionButtons(
  container: HTMLElement,
  info: ElementSourceInfo,
  config: DevtoolsClientRuntimeConfig,
  toast: (msg: string, isError?: boolean) => void,
): void {
  const openPugBtn = container.querySelector('[data-dt-action="open-pug"]')
  if (openPugBtn && info.src) {
    openPugBtn.addEventListener('click', () => {
      void openInEditor(config, { file: info.src!.file, line: info.src!.line }, toast)
    })
  }

  const openSchemaBtn = container.querySelector('[data-dt-action="open-schema"]')
  if (openSchemaBtn && info.schemaPath) {
    openSchemaBtn.addEventListener('click', () => {
      void openInEditor(
        config,
        { file: info.schemaPath, line: 1, fieldKey: info.fieldKey || undefined },
        toast,
      )
    })
  }

  const copySrcBtn = container.querySelector('[data-dt-action="copy-src"]')
  if (copySrcBtn && info.src) {
    copySrcBtn.addEventListener('click', () => {
      void navigator.clipboard.writeText(info.src!.raw).then(() => {
        toast(`Copied ${info.src!.raw}`)
      })
    })
  }
}
