/**
 * @file Development-Only Host Editor Bridge Hub & Path Validator.
 *
 * Manages an in-memory SSE pub/sub queue + polling ring buffer that delivers validated
 * repo-relative `{ file, line }` open requests from the browser Inspector to a connected
 * host editor daemon (`scripts/editor-bridge.py`), or optionally spawns a local editor
 * directly when running native Bun on the developer's workstation.
 */

import fs from 'node:fs'
import path from 'node:path'

/** Single validated open-in-editor request delivered to connected host daemons. */
export interface EditorOpenRequest {
  id: number
  file: string
  line: number
  requestedBy: string
  createdAt: string
}

/** Result of validating a candidate repo-relative file path. */
export interface ValidatedEditorTarget {
  ok: boolean
  file?: string
  absPath?: string
  line?: number
  error?: string
}

type BridgeListener = (req: EditorOpenRequest) => void

const MAX_BUFFER_SIZE = 50
const REQUEST_TTL_MS = 60_000

let nextRequestId = 1
const recentRequests: Array<EditorOpenRequest & { createdMs: number }> = []
const activeListeners = new Set<BridgeListener>()

/**
 * Finds the exact 1-based line number of a direct field key inside the specified top-level
 * JSON object key (e.g. `'fields'` in recipeNeo or `'schema'` in formMakerNeo) using a
 * lightweight brace-depth scanner. Ignores nested keys at deeper levels.
 *
 * @param absFilePath - Absolute path to the JSON schema file on disk
 * @param fieldKey - Exact field key name from `data-field`
 * @param topLevelKey - Top-level JSON property holding field definitions (default `'fields'`)
 * @returns 1-based line number of `"<fieldKey>":`, or `1` if not found
 */
export function findSchemaFieldLine(
  absFilePath: string,
  fieldKey: string,
  topLevelKey = 'fields',
): number {
  const targetKey = fieldKey.trim()
  if (!targetKey) {
    return 1
  }

  let content: string
  try {
    content = fs.readFileSync(absFilePath, 'utf-8')
  } catch {
    return 1
  }

  const stack: Array<'{' | '['> = []
  let line = 1
  let i = 0
  const len = content.length
  let inTopLevelFields = false
  let awaitingFieldsValue = false

  while (i < len) {
    const ch = content[i]

    if (ch === '\n') {
      line++
      i++
      continue
    }

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === ',' || ch === ':') {
      i++
      continue
    }

    if (ch === '{') {
      stack.push('{')
      if (awaitingFieldsValue && stack.length === 2) {
        inTopLevelFields = true
        awaitingFieldsValue = false
      }
      i++
      continue
    }

    if (ch === '}') {
      if (inTopLevelFields && stack.length === 2) {
        inTopLevelFields = false
      }
      stack.pop()
      i++
      continue
    }

    if (ch === '[') {
      stack.push('[')
      awaitingFieldsValue = false
      i++
      continue
    }

    if (ch === ']') {
      stack.pop()
      i++
      continue
    }

    if (ch === '"') {
      const startLine = line
      const strStart = i
      i++
      while (i < len) {
        const c = content[i]
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === '\n') {
          line++
        }
        if (c === '"') {
          i++
          break
        }
        i++
      }

      let lookahead = i
      while (
        lookahead < len &&
        (content[lookahead] === ' ' ||
          content[lookahead] === '\t' ||
          content[lookahead] === '\r' ||
          content[lookahead] === '\n')
      ) {
        lookahead++
      }
      const isObjectKey =
        lookahead < len && content[lookahead] === ':' && stack[stack.length - 1] === '{'

      if (isObjectKey) {
        let decodedKey: string
        try {
          decodedKey = JSON.parse(content.slice(strStart, i)) as string
        } catch {
          decodedKey = content.slice(strStart + 1, i - 1)
        }

        if (stack.length === 1) {
          awaitingFieldsValue = decodedKey === topLevelKey
        } else if (inTopLevelFields && stack.length === 2 && decodedKey === targetKey) {
          return startLine
        }
      }
      continue
    }

    i++
  }

  return 1
}

/**
 * Strictly validates that a requested file path is relative, free of traversal/null bytes,
 * resolves (including symlinks via `realpathSync`) strictly inside `repoRoot`, and exists.
 *
 * @param rawFile - Candidate repo-relative path string
 * @param rawLine - Candidate line number
 * @param repoRoot - Absolute repository root directory
 * @param fieldKey - Optional schema field key to locate inside JSON files
 * @param schemaFieldsKey - Top-level JSON key holding field definitions (default `'fields'`)
 * @returns Validated target object or error descriptor
 */
export function validateRepoRelativeFile(
  rawFile: string,
  rawLine: unknown,
  repoRoot: string,
  fieldKey?: string,
  schemaFieldsKey = 'fields',
): ValidatedEditorTarget {
  const cleaned = (rawFile || '').trim()
  if (!cleaned || cleaned.includes('\0') || cleaned.includes('\\')) {
    return { ok: false, error: 'Invalid file path' }
  }
  const normalized = cleaned.replace(/\/+/g, '/')
  if (normalized.startsWith('/') || normalized.split('/').includes('..')) {
    return { ok: false, error: 'Path traversal or absolute path rejected' }
  }

  let realRoot: string
  let realTarget: string
  try {
    realRoot = fs.realpathSync(repoRoot)
    const candidate = path.resolve(realRoot, normalized)
    if (!candidate.startsWith(`${realRoot}${path.sep}`)) {
      return { ok: false, error: 'Path escapes repository root' }
    }
    if (!fs.existsSync(candidate)) {
      return { ok: false, error: `File not found: ${normalized}` }
    }
    realTarget = fs.realpathSync(candidate)
    if (!realTarget.startsWith(`${realRoot}${path.sep}`)) {
      return { ok: false, error: 'Symlink escapes repository root' }
    }
    const stat = fs.statSync(realTarget)
    if (!stat.isFile()) {
      return { ok: false, error: `Not a regular file: ${normalized}` }
    }
  } catch {
    return { ok: false, error: `File not accessible: ${normalized}` }
  }

  let line = 1
  if (typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0) {
    line = rawLine
  } else if (typeof rawLine === 'string') {
    const parsed = Number.parseInt(rawLine, 10)
    if (Number.isInteger(parsed) && parsed > 0) {
      line = parsed
    }
  }

  if (fieldKey && normalized.toLowerCase().endsWith('.json')) {
    const resolvedLine = findSchemaFieldLine(realTarget, fieldKey, schemaFieldsKey)
    if (resolvedLine > 0) {
      line = resolvedLine
    }
  }

  return {
    ok: true,
    file: path.relative(realRoot, realTarget).split(path.sep).join('/'),
    absPath: realTarget,
    line,
  }
}

function pruneExpired(nowMs: number): void {
  while (recentRequests.length > 0 && nowMs - recentRequests[0].createdMs > REQUEST_TTL_MS) {
    recentRequests.shift()
  }
  if (recentRequests.length > MAX_BUFFER_SIZE) {
    recentRequests.splice(0, recentRequests.length - MAX_BUFFER_SIZE)
  }
}

/**
 * Enqueues a validated editor open request and broadcasts it to all active SSE listeners.
 *
 * @param input - Validated file path, line number, and requester username
 * @returns Recorded `EditorOpenRequest` with monotonic ID
 */
export function enqueueEditorOpenRequest(input: {
  file: string
  line: number
  requestedBy: string
}): EditorOpenRequest {
  const nowMs = Date.now()
  pruneExpired(nowMs)

  const record: EditorOpenRequest & { createdMs: number } = {
    id: nextRequestId++,
    file: input.file,
    line: input.line,
    requestedBy: input.requestedBy,
    createdAt: new Date(nowMs).toISOString(),
    createdMs: nowMs,
  }
  recentRequests.push(record)

  const publicEvent: EditorOpenRequest = {
    id: record.id,
    file: record.file,
    line: record.line,
    requestedBy: record.requestedBy,
    createdAt: record.createdAt,
  }

  for (const listener of activeListeners) {
    try {
      listener(publicEvent)
    } catch {
      activeListeners.delete(listener)
    }
  }

  return publicEvent
}

/**
 * Returns pending open requests with `id > sinceId` for HTTP polling daemons.
 *
 * @param sinceId - Last processed monotonic request ID
 * @returns Pending requests array and latest cursor ID
 */
export function getPendingRequestsSince(sinceId: number): {
  requests: EditorOpenRequest[]
  latestId: number
} {
  pruneExpired(Date.now())
  const filtered = recentRequests
    .filter((r) => r.id > sinceId)
    .map(({ id, file, line, requestedBy, createdAt }) => ({
      id,
      file,
      line,
      requestedBy,
      createdAt,
    }))
  const latestId =
    recentRequests.length > 0 ? recentRequests[recentRequests.length - 1].id : sinceId
  return { requests: filtered, latestId }
}

/**
 * Subscribes an SSE listener to live editor-open requests.
 *
 * @param listener - Callback invoked for each new `EditorOpenRequest`
 * @returns Unsubscribe cleanup function
 */
export function subscribeEditorBridge(listener: BridgeListener): () => void {
  activeListeners.add(listener)
  return () => {
    activeListeners.delete(listener)
  }
}

/**
 * Returns the number of currently connected SSE host editor bridge daemons.
 *
 * @returns Active SSE listener count
 */
export function getConnectedBridgeCount(): number {
  return activeListeners.size
}

/**
 * Clears in-memory bridge queue and listeners (primarily for unit tests).
 */
export function resetEditorBridgeState(): void {
  recentRequests.length = 0
  activeListeners.clear()
  nextRequestId = 1
}

/**
 * Attempts to open a validated file directly on the host workstation (no shell).
 * Useful when running native Bun on macOS without a separate Python bridge daemon.
 *
 * @param absFilePath - Absolute validated file path inside `repoRoot`
 * @param line - 1-based line number
 * @param editorCmd - Editor binary name (`'zed'`, `'code'`, `'cursor'`)
 * @returns True if spawned successfully, false otherwise
 */
export function tryDirectHostOpen(
  absFilePath: string,
  line: number,
  editorCmd: string,
): boolean {
  const editor = editorCmd.trim().toLowerCase()
  if (!editor) {
    return false
  }
  const fileLine = `${absFilePath}:${line}`
  let argv: string[]
  if (editor === 'code' || editor === 'cursor') {
    argv = [editor, '-g', fileLine]
  } else if (editor === 'zed') {
    argv = ['zed', fileLine]
  } else {
    return false
  }

  try {
    const proc = Bun.spawn(argv, {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    })
    proc.unref?.()
    return true
  } catch {
    return false
  }
}
