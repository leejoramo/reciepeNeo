#!/usr/bin/env bun
/**
 * @fileoverview Development watcher that builds client bundles and runs the Elysia server with hot restart.
 *
 * @category dev
 * @alias watch-dev, dev
 * @usage rs_tools watch-dev
 */

import fs from 'node:fs'
import path from 'node:path'
import { buildClient } from '../build/build-client'

const APP_ROOT = path.resolve(import.meta.dir, '../../..')
const CLIENT_DIR = path.join(APP_ROOT, 'src/client')
const STYLES_DIR = path.join(APP_ROOT, 'src/styles')
const DEVTOOLS_CLIENT_DIR = path.join(APP_ROOT, 'src/devtools/core/client')

async function main(): Promise<void> {
  await buildClient({ appRoot: APP_ROOT, verbose: true })

  let rebuildTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleRebuild = (): void => {
    if (rebuildTimer) {
      clearTimeout(rebuildTimer)
    }
    rebuildTimer = setTimeout(() => {
      void buildClient({ appRoot: APP_ROOT, verbose: true })
    }, 120)
  }

  if (fs.existsSync(CLIENT_DIR)) {
    fs.watch(CLIENT_DIR, { recursive: true }, (_event, filename) => {
      if (!filename || !filename.endsWith('.ts')) {
        return
      }
      scheduleRebuild()
    })
  }

  if (fs.existsSync(STYLES_DIR)) {
    fs.watch(STYLES_DIR, { recursive: true }, (_event, filename) => {
      if (!filename || !filename.endsWith('.css')) {
        return
      }
      scheduleRebuild()
    })
  }

  if (fs.existsSync(DEVTOOLS_CLIENT_DIR)) {
    fs.watch(DEVTOOLS_CLIENT_DIR, { recursive: true }, (_event, filename) => {
      if (!filename || (!filename.endsWith('.ts') && !filename.endsWith('.css'))) {
        return
      }
      scheduleRebuild()
    })
  }

  const serverProc = Bun.spawn(['bun', '--watch', 'src/server.ts'], {
    cwd: APP_ROOT,
    stdio: ['inherit', 'inherit', 'inherit'],
  })

  process.on('SIGINT', () => {
    serverProc.kill()
    process.exit(0)
  })
  process.on('SIGTERM', () => {
    serverProc.kill()
    process.exit(0)
  })

  const exitCode = await serverProc.exited
  process.exit(exitCode)
}

if (import.meta.main) {
  await main()
}
