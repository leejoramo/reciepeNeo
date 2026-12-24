#!/usr/bin/env bun
/**
 * @fileoverview Site-wide pooled read-only WCAG 2.1 AA Accessibility Audit CLI (`rs_tools a11y`).
 *
 * Auto-spawns an isolated ephemeral server (real `content/` read-only with `GIT_ENABLED=false`
 * + temporary seeded SQLite DB with sample Inventory, Tasks, and a Super User account), or
 * targets an already-running server via `--url=http://...`.
 *
 * @category testing
 * @alias a11y, test-a11y
 * @usage rs_tools a11y [--filter=<substring>] [--themes=neo,neo-dark] [--url=<base>] [--concurrency=N] [--update-baseline] [--record] [--baseline-report] [--history] [--fail-on=none|critical|serious|new]
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUser, grantRole } from '@/auth/rbacService'
import type { A11yRouteTarget } from '@/devtools/core/config'
import {
  type A11yProjectAdapter,
  parseA11yCliArgs,
  runA11yAuditSweep,
} from '@/devtools/core/a11y/a11yRunnerCore'
import { APP_ROOT, RECIPE_NEO_A11Y_PATHS } from '@/devtools/recipeNeoAdapter'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import { createInventoryItem, createLocation } from '@/modules/inventory/inventoryService'
import { listRecipeSummaries } from '@/modules/recipes/storage'
import { createChecklistTemplate } from '@/modules/tasks/checklistService'
import { createWorkItem } from '@/modules/tasks/workItemService'
import { listSections } from '@/content/sectionRegistry'
import { buildClient } from '../build/build-client'

const A11Y_PORT = Number(process.env.A11Y_PORT || 5097)
const A11Y_USERNAME = 'a11y-admin'
const A11Y_PASSWORD = 'A11yPassword123!'

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf-8')) as {
      version?: string
    }
    return pkg.version || '1.0.0'
  } catch {
    return '1.0.0'
  }
}

async function waitForServer(url: string, timeoutMs = 15_000): Promise<boolean> {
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

async function createSeededTempDb(): Promise<{ tmpDir: string; dbPath: string }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-a11y-'))
  const dbPath = path.join(tmpDir, 'a11y-audit.sqlite')
  const db = getDatabase(dbPath)
  runMigrations(db)

  const admin = await createUser(
    {
      username: A11Y_USERNAME,
      email: 'a11y-admin@example.com',
      displayName: 'A11y Admin',
      password: A11Y_PASSWORD,
    },
    db,
  )
  grantRole('user', admin.id, 'Super User', '/', db)

  // Seed realistic sample Inventory & Tasks rows so those views render full UI states
  try {
    const loc = createLocation({ name: 'Main Kitchen', locationType: 'room' }, db)
    createInventoryItem(
      {
        name: 'All-Purpose Flour',
        itemType: 'ingredient',
        baseUnit: 'g',
        initialQty: 5000,
        parQty: 2000,
        locationId: loc.id,
      },
      admin.id,
      db,
    )
    createChecklistTemplate(
      {
        title: 'Opening Check',
        category: 'shift',
        shiftWindow: 'opening',
        scheduleType: 'daily',
        sourceMode: 'manual',
        items: [{ title: 'Turn on ovens' }, { title: 'Verify fridge temperatures' }],
      },
      admin.id,
      db,
    )
    createWorkItem(
      {
        title: 'Restock napkins',
        kind: 'task',
      },
      admin.id,
      true,
      db,
    )
  } catch {
    // Non-fatal if seed data already exists or optional module schema differs
  }

  closeDatabase()
  return { tmpDir, dbPath }
}

const adapter: A11yProjectAdapter = {
  appVersion: readAppVersion(),
  paths: RECIPE_NEO_A11Y_PATHS,
  availableThemes: [
    { id: 'neo', label: 'Neo (Light)', isDefault: true },
    { id: 'neo-dark', label: 'Neo Dark' },
    { id: 'neo2', label: 'Neo2 (Light)' },
    { id: 'neo2-dark', label: 'Neo2 Dark' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ],
  defaultThemeIds: ['neo', 'neo-dark'],
  themeAliases: {
    'neo-light': 'neo',
    'neo2-light': 'neo2',
  },
  startOrResolveServer: async (explicitUrl) => {
    if (explicitUrl) {
      return {
        baseUrl: explicitUrl,
        stop: async () => undefined,
      }
    }

    await buildClient({ appRoot: APP_ROOT, verbose: false })
    const { tmpDir, dbPath } = await createSeededTempDb()
    const baseUrl = `http://127.0.0.1:${A11Y_PORT}`

    const serverProc = Bun.spawn(['bun', 'src/server.ts'], {
      cwd: APP_ROOT,
      env: {
        ...process.env,
        PORT: String(A11Y_PORT),
        APP_ENV: 'testing',
        APP_PREFIX: '',
        AUTH_ENABLED: 'true',
        SQLITE_DB_PATH: dbPath,
        GIT_ENABLED: 'false',
        LOG_LEVEL: 'ERROR',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const ready = await waitForServer(baseUrl)
    if (!ready) {
      serverProc.kill()
      fs.rmSync(tmpDir, { recursive: true, force: true })
      throw new Error(`[a11y] Timed out waiting for ephemeral server at ${baseUrl}`)
    }

    return {
      baseUrl,
      stop: async () => {
        serverProc.kill()
        await serverProc.exited
        fs.rmSync(tmpDir, { recursive: true, force: true })
      },
    }
  },
  discoverTargets: async () => {
    const targets: A11yRouteTarget[] = [
      { route: 'login', path: '/login', publicRoute: true },
      { route: '404', path: '/__a11y_nonexistent_route__', publicRoute: true },
      { route: 'home', path: '/' },
      { route: 'recipes', path: '/recipes' },
      { route: 'recipes/new', path: '/recipes/new' },
      { route: 'inventory', path: '/inventory' },
      { route: 'inventory/locations', path: '/inventory?tab=locations' },
      { route: 'tasks', path: '/tasks' },
      { route: 'tasks/templates', path: '/tasks/templates', adminOnly: true },
      { route: 'notifications', path: '/notifications' },
      { route: 'confirmations', path: '/confirmations' },
      { route: 'profile', path: '/profile' },
      { route: 'stats', path: '/stats', adminOnly: true },
      { route: 'validate-all', path: '/validate-all', adminOnly: true },
      { route: 'api/docs', path: '/api/docs', adminOnly: true },
      { route: 'admin/users', path: '/admin/users', adminOnly: true },
      { route: 'admin/navigation', path: '/admin/navigation', adminOnly: true },
      { route: 'admin/health', path: '/admin/health', adminOnly: true },
      { route: 'admin/logs', path: '/admin/logs', adminOnly: true },
      { route: 'admin/accessibility', path: '/admin/accessibility', adminOnly: true },
      // Representative interactive states
      { route: 'state/global-search', path: '/', interactiveState: 'global-search-modal', theme: 'neo' },
      { route: 'state/print-mode', path: '/recipes', interactiveState: 'print-mode', theme: 'neo' },
    ]

    try {
      const recipes = listRecipeSummaries()
      const firstPublished = recipes.find((r) => r.status === 'Published') || recipes[0]
      if (firstPublished) {
        targets.push({
          route: 'recipe/detail',
          path: `/recipes/${firstPublished.category}/${firstPublished.slug}`,
        })
      }
    } catch {
      // Ignore if content dir unavailable
    }

    try {
      for (const sec of listSections()) {
        if (sec.id !== 'recipes' && sec.scopePath) {
          targets.push({ route: `section/${sec.id}`, path: sec.scopePath })
        }
      }
    } catch {
      // Ignore if content dir unavailable
    }

    return targets
  },
  authenticate: async (context, baseUrl) => {
    const page = await context.newPage()
    await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' })
    const userInput = page.locator('#login-identifier')
    if ((await userInput.count()) > 0) {
      await userInput.fill(A11Y_USERNAME)
      await page.locator('#login-password').fill(A11Y_PASSWORD)
      await page.getByRole('button', { name: 'Sign In' }).click()
      await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 10_000 })
    }
    await page.close()
  },
  applyTheme: async (page, themeId) => {
    await page.addInitScript((tid) => {
      try {
        window.localStorage.setItem('rs_theme', tid)
      } catch {
        // ignore
      }
    }, themeId)
  },
  runInteractiveState: async (page, stateName) => {
    if (stateName === 'global-search-modal') {
      const trigger = page.locator('[data-action="open-search"]').first()
      if ((await trigger.count()) > 0) {
        await trigger.click()
        await page.waitForSelector('#global-search-dialog[open]', { timeout: 3_000 }).catch(() => undefined)
      }
    } else if (stateName === 'print-mode') {
      await page.emulateMedia({ media: 'print' })
    }
  },
}

if (import.meta.main) {
  const options = parseA11yCliArgs(process.argv.slice(2))
  const exitCode = await runA11yAuditSweep(adapter, options)
  process.exit(exitCode)
}
