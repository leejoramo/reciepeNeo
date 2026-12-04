#!/usr/bin/env bun
/**
 * @fileoverview Client-side TypeScript bundler with ESM code-splitting and Blades CSS vendor sync.
 *
 * @category build
 * @alias build-client, client-build
 * @usage rs_tools build-client
 */

import fs from 'node:fs'
import path from 'node:path'

export interface BuildClientOptions {
  appRoot?: string
  verbose?: boolean
}

/**
 * Compiles all top-level browser entrypoints in `src/client/*.ts` into `public/js/`
 * using native `Bun.build` ESM code-splitting, and syncs `blades.min.css` to `public/vendor/css/`.
 *
 * @param options - Build options
 * @returns True if build succeeded
 */
export async function buildClient(options: BuildClientOptions = {}): Promise<boolean> {
  const startTime = performance.now()
  const verbose = options.verbose ?? true
  const appRoot = options.appRoot || path.resolve(import.meta.dir, '../../..')
  const clientDir = path.join(appRoot, 'src/client')
  const outDir = path.join(appRoot, 'public/js')
  const chunksDir = path.join(outDir, 'chunks')

  // 1. Sync Blades CSS from node_modules into public/vendor/css/
  const bladesSrc = path.join(appRoot, 'node_modules/@anyblades/blades/css/blades.min.css')
  const vendorCssDir = path.join(appRoot, 'public/vendor/css')
  if (fs.existsSync(bladesSrc)) {
    fs.mkdirSync(vendorCssDir, { recursive: true })
    fs.copyFileSync(bladesSrc, path.join(vendorCssDir, 'blades.min.css'))
  }

  if (!fs.existsSync(clientDir)) {
    if (verbose) {
      console.warn(`[build-client] Client directory not found: ${clientDir}`)
    }
    return true
  }

  const entrypoints = fs
    .readdirSync(clientDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts'))
    .map((entry) => path.join(clientDir, entry.name))

  if (entrypoints.length === 0) {
    if (verbose) {
      console.warn(`[build-client] No client entrypoints found in ${clientDir}`)
    }
    return true
  }

  if (fs.existsSync(chunksDir)) {
    fs.rmSync(chunksDir, { recursive: true, force: true })
  }
  fs.mkdirSync(chunksDir, { recursive: true })

  const result = await Bun.build({
    entrypoints,
    outdir: outDir,
    root: clientDir,
    splitting: true,
    format: 'esm',
    sourcemap: 'linked',
    naming: {
      entry: '[dir]/[name].[ext]',
      chunk: 'chunks/[name]-[hash].[ext]',
    },
  })

  if (!result.success) {
    console.error('[build-client] Build failed:')
    for (const logItem of result.logs) {
      console.error(logItem)
    }
    return false
  }

  if (verbose) {
    const elapsed = (performance.now() - startTime).toFixed(0)
    console.log(
      `[build-client] Built ${entrypoints.length} entrypoints (${result.outputs.length} outputs) in ${elapsed}ms`,
    )
  }
  return true
}

if (import.meta.main) {
  const ok = await buildClient()
  process.exit(ok ? 0 : 1)
}
