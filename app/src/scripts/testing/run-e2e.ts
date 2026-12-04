#!/usr/bin/env bun
/**
 * @fileoverview Runs Playwright E2E and axe-core WCAG AA tests against an isolated test server.
 *
 * @category testing
 * @alias e2e, test-e2e
 * @usage rs_tools run-e2e [playwright args...]
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildClient } from '../build/build-client'

const APP_ROOT = path.resolve(import.meta.dir, '../../..')
const E2E_PORT = Number(process.env.E2E_PORT || 5099)
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`

async function waitForServer(url: string, timeoutMs: number = 15_000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/heartbeat`)
      if (res.ok) {
        return true
      }
    } catch {
      // retry
    }
    await Bun.sleep(150)
  }
  return false
}

async function main(): Promise<void> {
  const built = await buildClient({ appRoot: APP_ROOT, verbose: false })
  if (!built) {
    process.exit(1)
  }

  const tmpRecipes = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-e2e-'))
  fs.mkdirSync(path.join(tmpRecipes, 'dessert', 'creme-brulee'), { recursive: true })
  fs.writeFileSync(
    path.join(tmpRecipes, 'dessert', 'creme-brulee', 'creme-brulee.md'),
    `---
tags: vegetarian, dessert, star
servings: 6.0 portions
---

# Creme Brulee

## Description

Classic vanilla bean custard with caramelized sugar crust.

## Ingredients

- *600g* heavy cream (40% fat)
- *1* vanilla bean
- *40g* white sugar
- *4* egg yolks

## Instructions

1. Preheat oven to 150°C.
2. Bake custard until set with a slight jiggle.
`,
    'utf-8',
  )

  const serverProc = Bun.spawn(['bun', 'src/server.ts'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      PORT: String(E2E_PORT),
      APP_ENV: 'testing',
      APP_PREFIX: '',
      RECIPES_DIR: tmpRecipes,
      SQLITE_DB_PATH: ':memory:',
      GIT_ENABLED: 'false',
      LOG_LEVEL: 'ERROR',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })

  try {
    const ready = await waitForServer(BASE_URL)
    if (!ready) {
      console.error('[run-e2e] Timed out waiting for E2E server to start.')
      process.exit(1)
    }

    const passArgs = process.argv.slice(2)
    const pwProc = Bun.spawn(['bun', 'x', 'playwright', 'test', ...passArgs], {
      cwd: APP_ROOT,
      env: {
        ...process.env,
        E2E_PORT: String(E2E_PORT),
        E2E_BASE_URL: BASE_URL,
      },
      stdio: ['inherit', 'inherit', 'inherit'],
    })

    const exitCode = await pwProc.exited
    process.exitCode = exitCode
  } finally {
    serverProc.kill()
    await serverProc.exited
    fs.rmSync(tmpRecipes, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  await main()
}
