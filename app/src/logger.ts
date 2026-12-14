/**
 * @file Structured console logger with level filtering and source path labels.
 */

import path from 'node:path'

const LEVELS: Record<string, number> = {
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  ERROR: 40,
  SILENT: 100,
}

/**
 * Optional sink callback invoked when `WARN` or `ERROR` messages are emitted.
 */
export type LogSinkFn = (
  level: 'WARN' | 'ERROR',
  scope: string,
  message: string,
  args: unknown[],
) => void

let registeredLogSink: LogSinkFn | null = null

/**
 * Registers (or clears) a persistent log sink for `WARN` and `ERROR` events.
 *
 * @param sink - Sink callback or `null` to disable
 */
export function registerLogSink(sink: LogSinkFn | null): void {
  registeredLogSink = sink
}

/**
 * Logger interface returned by `createLogger`.
 */
export interface AppLogger {
  DEBUG: (message: string, ...args: unknown[]) => void
  INFO: (message: string, ...args: unknown[]) => void
  WARN: (message: string, ...args: unknown[]) => void
  ERROR: (message: string, ...args: unknown[]) => void
}

/**
 * Converts a module `import.meta.url` or file path into a short relative label.
 *
 * @param moduleUrl - Module URL or path
 * @returns Short relative source path
 */
export function relativePath(moduleUrl: string): string {
  const filePath = moduleUrl.startsWith('file://') ? new URL(moduleUrl).pathname : moduleUrl
  const srcRoot = path.resolve(import.meta.dir)
  return path.relative(srcRoot, filePath) || path.basename(filePath)
}

/**
 * Creates a scoped structured logger respecting `LOG_LEVEL`.
 *
 * @param scope - Module or component label
 * @returns AppLogger instance
 */
export function createLogger(scope: string): AppLogger {
  const shouldLog = (level: string): boolean => {
    const configured = (process.env.LOG_LEVEL || 'INFO').toUpperCase()
    const threshold = LEVELS[configured] ?? LEVELS.INFO
    const current = LEVELS[level] ?? LEVELS.INFO
    return current >= threshold
  }

  const emit = (level: string, fn: (...args: unknown[]) => void, message: string, args: unknown[]) => {
    if (!shouldLog(level)) {
      return
    }
    const ts = new Date().toISOString()
    if (args.length > 0) {
      fn(`[${ts}] [${level}] [${scope}] ${message}`, ...args)
    } else {
      fn(`[${ts}] [${level}] [${scope}] ${message}`)
    }
    if ((level === 'WARN' || level === 'ERROR') && registeredLogSink) {
      try {
        registeredLogSink(level, scope, message, args)
      } catch {
        // Never allow sink failures to crash request logging
      }
    }
  }

  return {
    DEBUG: (message, ...args) => emit('DEBUG', console.debug, message, args),
    INFO: (message, ...args) => emit('INFO', console.info, message, args),
    WARN: (message, ...args) => emit('WARN', console.warn, message, args),
    ERROR: (message, ...args) => emit('ERROR', console.error, message, args),
  }
}
