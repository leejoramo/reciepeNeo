/**
 * @file Framework-agnostic Web-Standard `Request` -> `Response` handlers for the
 * dev-only Host Editor Bridge API (`/api/dev/editor-bridge/*`).
 *
 * Zero Elysia dependency so this module stays 100% portable across repositories.
 */

import type { EditorBridgeConfig } from '../config'
import {
  enqueueEditorOpenRequest,
  getConnectedBridgeCount,
  getPendingRequestsSince,
  subscribeEditorBridge,
  tryDirectHostOpen,
  validateRepoRelativeFile,
} from './editorBridgeService'

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

/**
 * Handles `GET /api/dev/editor-bridge/status`.
 *
 * @param config - Editor bridge configuration
 * @returns JSON `Response` (404 outside development)
 */
export function handleBridgeStatus(config: EditorBridgeConfig): Response {
  if (!config.isDev()) {
    return jsonResponse({ error: 'Not Found' }, 404)
  }
  return jsonResponse({
    enabled: true,
    connectedBridges: getConnectedBridgeCount(),
    directEditorEnabled: Boolean(config.directEditorCmd && config.directEditorCmd.trim()),
    repoRoot: config.repoRoot,
    bridgeHelpCommand: config.bridgeHelpCommand,
  })
}

/**
 * Handles `POST /api/dev/editor-bridge/open`.
 *
 * @param body - Parsed JSON body (`{ file, line, fieldKey }`)
 * @param requestedBy - Authenticated requester label
 * @param config - Editor bridge configuration
 * @returns JSON `Response` (404 outside development, 400 on invalid path)
 */
export function handleBridgeOpen(
  body: unknown,
  requestedBy: string,
  config: EditorBridgeConfig,
): Response {
  if (!config.isDev()) {
    return jsonResponse({ error: 'Not Found' }, 404)
  }

  const payload = (body ?? {}) as {
    file?: unknown
    line?: unknown
    fieldKey?: unknown
  }
  const validated = validateRepoRelativeFile(
    typeof payload.file === 'string' ? payload.file : '',
    payload.line,
    config.repoRoot,
    typeof payload.fieldKey === 'string' ? payload.fieldKey : undefined,
    config.schemaFieldsKey,
  )
  if (!validated.ok || !validated.file || !validated.line || !validated.absPath) {
    return jsonResponse({ ok: false, error: validated.error || 'Invalid file target' }, 400)
  }

  const connectedBridges = getConnectedBridgeCount()
  if (connectedBridges === 0 && config.directEditorCmd) {
    const opened = tryDirectHostOpen(validated.absPath, validated.line, config.directEditorCmd)
    if (opened) {
      return jsonResponse({
        ok: true,
        file: validated.file,
        line: validated.line,
        connectedBridges: 0,
        openedDirectly: true,
      })
    }
  }

  const record = enqueueEditorOpenRequest({
    file: validated.file,
    line: validated.line,
    requestedBy: requestedBy || 'developer',
  })

  return jsonResponse({
    ok: true,
    id: record.id,
    file: record.file,
    line: record.line,
    connectedBridges,
    openedDirectly: false,
  })
}

/**
 * Handles `GET /api/dev/editor-bridge/poll?since=<id>`.
 *
 * @param sinceRaw - Raw `since` query parameter
 * @param config - Editor bridge configuration
 * @returns JSON `Response` with pending open requests (404 outside development)
 */
export function handleBridgePoll(sinceRaw: string | undefined, config: EditorBridgeConfig): Response {
  if (!config.isDev()) {
    return jsonResponse({ error: 'Not Found' }, 404)
  }
  const parsed = sinceRaw ? Number.parseInt(sinceRaw, 10) : 0
  const sinceId = Number.isInteger(parsed) && parsed > 0 ? parsed : 0
  return jsonResponse(getPendingRequestsSince(sinceId))
}

/**
 * Handles `GET /api/dev/editor-bridge/stream` (Server-Sent Events).
 *
 * @param request - Incoming Web `Request`
 * @param config - Editor bridge configuration
 * @returns `text/event-stream` `Response` (404 outside development)
 */
export function handleBridgeStream(request: Request, config: EditorBridgeConfig): Response {
  if (!config.isDev()) {
    return jsonResponse({ error: 'Not Found' }, 404)
  }

  const encoder = new TextEncoder()
  let unsubscribe: (() => void) | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null

  const cleanup = (): void => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
  }

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(': connected\n\n'))

      unsubscribe = subscribeEditorBridge((req) => {
        try {
          const msg = `event: open\nid: ${req.id}\ndata: ${JSON.stringify(req)}\n\n`
          controller.enqueue(encoder.encode(msg))
        } catch {
          cleanup()
        }
      })

      heartbeatTimer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': keepalive\n\n'))
        } catch {
          cleanup()
        }
      }, 25_000)

      request.signal.addEventListener('abort', () => {
        cleanup()
        try {
          controller.close()
        } catch {
          // Stream already closed
        }
      })
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
