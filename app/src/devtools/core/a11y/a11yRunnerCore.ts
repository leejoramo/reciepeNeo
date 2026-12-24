/**
 * @file Generic Pooled Playwright Chromium + `@axe-core/playwright` Accessibility Sweep Engine.
 *
 * Uses a single Chromium browser, optional shared auth `storageState`, a concurrent tab pool,
 * and a context-wide `POST/PUT/PATCH/DELETE` abort guard so sweeps are fast and 100% read-only.
 */

import fs from 'node:fs'
import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { type BrowserContext, chromium, type Page } from '@playwright/test'
import type { A11yAuditPaths, A11yRouteTarget, A11yThemePreset } from '../config'
import {
  type A11yBaselineFile,
  type A11yExclusionRule,
  type A11yFailOnMode,
  type A11yFinding,
  buildA11yAuditReport,
  buildA11yHistoryEntry,
  classifyAxeViolations,
  evaluateA11yExitCode,
  parseA11yHistoryJsonl,
  type RawAxeViolation,
  renderA11yMarkdownReport,
  renderA11yProgressMarkdown,
  renderA11yTerminalSummary,
  renderBaselineTerminalReport,
  renderHistoryTerminalReport,
  shouldRecordHistoryEntry,
} from './a11yAnalyzer'

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']
const MAX_ARCHIVE_SNAPSHOTS = 30

/** Parsed CLI flags accepted by `runA11yAuditSweep()`. */
export interface A11yCliOptions {
  filter: string | null
  concurrency: number
  updateBaseline: boolean
  record: boolean
  baselineReport: boolean
  history: boolean
  failOn: A11yFailOnMode
  themes: string[] | null
  url: string | null
}

/** Host adapter contract supplying routes, auth, theme switching, and interactive state hooks. */
export interface A11yProjectAdapter {
  appVersion: string
  paths: A11yAuditPaths
  availableThemes: A11yThemePreset[]
  defaultThemeIds: string[]
  themeAliases?: Record<string, string>
  /** Ensures a server is running and returns `{ baseUrl, stop }`. */
  startOrResolveServer: (explicitUrl: string | null) => Promise<{
    baseUrl: string
    stop: () => Promise<void>
  }>
  /** Discovers all routes to sweep against `baseUrl`. */
  discoverTargets: (baseUrl: string) => Promise<A11yRouteTarget[]>
  /** Optional auth hook executed once to capture `storageState` for protected routes. */
  authenticate?: (context: BrowserContext, baseUrl: string) => Promise<void>
  /** Optional theme applier invoked before navigation/scan on a page. */
  applyTheme?: (page: Page, themeId: string) => Promise<void>
  /** Optional interactive state hook (e.g. opening search modal, mobile drawer, print mode). */
  runInteractiveState?: (page: Page, stateName: string) => Promise<void>
}

/**
 * Parses standard CLI flags for an accessibility audit runner.
 *
 * @param argv - CLI arguments (`process.argv.slice(2)`)
 * @returns Parsed `A11yCliOptions`
 */
export function parseA11yCliArgs(argv: string[]): A11yCliOptions {
  let filter: string | null = null
  let concurrency = Number.parseInt(process.env.A11Y_CONCURRENCY || '', 10)
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    concurrency = 8
  }
  let updateBaseline = false
  let record = false
  let baselineReport = false
  let history = false
  let failOn: A11yFailOnMode = 'none'
  let themes: string[] | null = null
  let url: string | null = null

  for (const arg of argv) {
    if (arg.startsWith('--filter=')) {
      filter = arg.slice('--filter='.length).trim().toLowerCase() || null
    } else if (arg.startsWith('--concurrency=')) {
      const parsed = Number.parseInt(arg.slice('--concurrency='.length), 10)
      if (Number.isInteger(parsed) && parsed > 0) {
        concurrency = parsed
      }
    } else if (arg.startsWith('--themes=')) {
      const raw = arg.slice('--themes='.length).trim()
      if (raw) {
        themes = raw
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      }
    } else if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length).trim().replace(/\/+$/, '') || null
    } else if (arg === '--update-baseline') {
      updateBaseline = true
    } else if (arg === '--record') {
      record = true
    } else if (arg === '--baseline-report') {
      baselineReport = true
    } else if (arg === '--history') {
      history = true
    } else if (arg.startsWith('--fail-on=')) {
      const val = arg.slice('--fail-on='.length).trim()
      if (val === 'none' || val === 'critical' || val === 'serious' || val === 'new') {
        failOn = val
      }
    }
  }

  return {
    filter,
    concurrency,
    updateBaseline,
    record,
    baselineReport,
    history,
    failOn,
    themes,
    url,
  }
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T
  } catch {
    return null
  }
}

function pruneArchiveDir(archiveDir: string): void {
  if (!fs.existsSync(archiveDir)) {
    return
  }
  const jsonFiles = fs
    .readdirSync(archiveDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
  while (jsonFiles.length > MAX_ARCHIVE_SNAPSHOTS) {
    const oldest = jsonFiles.shift()!
    const stem = oldest.slice(0, -'.json'.length)
    fs.rmSync(path.join(archiveDir, oldest), { force: true })
    fs.rmSync(path.join(archiveDir, `${stem}.md`), { force: true })
  }
}

async function attachReadOnlyGuard(context: BrowserContext): Promise<void> {
  await context.route('**/*', async (route) => {
    const method = route.request().method().toUpperCase()
    if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
      await route.abort()
      return
    }
    await route.continue()
  })
}

/**
 * Runs a full or filtered pooled WCAG 2.1 AA accessibility sweep using the supplied adapter.
 *
 * @param adapter - Host project adapter
 * @param options - Parsed CLI options
 * @returns Process exit code (`0` in advisory mode)
 */
export async function runA11yAuditSweep(
  adapter: A11yProjectAdapter,
  options: A11yCliOptions,
): Promise<number> {
  const baselinePath = path.join(adapter.paths.baselineDir, 'baseline.json')
  const historyPath = path.join(adapter.paths.baselineDir, 'history.jsonl')
  const progressPath = path.join(adapter.paths.baselineDir, 'progress.md')
  const exclusionsPath = path.join(adapter.paths.baselineDir, 'exclusions.json')

  if (options.baselineReport) {
    const baseline = safeReadJson<A11yBaselineFile>(baselinePath)
    if (!baseline) {
      console.log('No baseline.json found yet. Run `bun run test:a11y:baseline` to create one.')
      return 0
    }
    console.log(renderBaselineTerminalReport(baseline))
    return 0
  }

  if (options.history) {
    if (!fs.existsSync(historyPath)) {
      console.log('No history.jsonl found yet. Run `bun run test:a11y:baseline` to start tracking.')
      return 0
    }
    const entries = parseA11yHistoryJsonl(fs.readFileSync(historyPath, 'utf-8'))
    console.log(renderHistoryTerminalReport(entries))
    return 0
  }

  // Resolve active themes (honoring aliases like neo-light -> neo)
  const validThemeMap = new Map(adapter.availableThemes.map((t) => [t.id, t]))
  const requestedThemes =
    options.themes && options.themes.length > 0 ? options.themes : adapter.defaultThemeIds
  const activeThemes: A11yThemePreset[] = []
  for (const rawId of requestedThemes) {
    const resolved = adapter.themeAliases?.[rawId] ?? rawId
    const preset = validThemeMap.get(resolved)
    if (preset && !activeThemes.some((t) => t.id === preset.id)) {
      activeThemes.push(preset)
    }
  }
  if (activeThemes.length === 0) {
    activeThemes.push(adapter.availableThemes[0])
  }

  const server = await adapter.startOrResolveServer(options.url)
  const browser = await chromium.launch({ headless: true })

  try {
    const allTargets = await adapter.discoverTargets(server.baseUrl)
    const filteredTargets = options.filter
      ? allTargets.filter(
          (t) =>
            t.route.toLowerCase().includes(options.filter!) ||
            t.path.toLowerCase().includes(options.filter!),
        )
      : allTargets

    // Expand targets across requested themes (skip duplicating explicitly theme-pinned targets)
    const expandedTargets: A11yRouteTarget[] = []
    for (const target of filteredTargets) {
      if (target.theme) {
        expandedTargets.push(target)
        continue
      }
      for (const theme of activeThemes) {
        const suffix = theme.isDefault ? '' : ` [${theme.id}]`
        expandedTargets.push({
          ...target,
          route: `${target.route}${suffix}`,
          theme: theme.id,
        })
      }
    }

    // Prepare authenticated storageState if adapter defines authenticate()
    let storageState: Awaited<ReturnType<BrowserContext['storageState']>> | undefined
    if (adapter.authenticate) {
      const authCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      await adapter.authenticate(authCtx, server.baseUrl)
      storageState = await authCtx.storageState()
      await authCtx.close()
    }

    const authContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      storageState,
    })
    const publicContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    })
    await attachReadOnlyGuard(authContext)
    await attachReadOnlyGuard(publicContext)

    const wcagFindings: A11yFinding[] = []
    const bestPracticeFindings: A11yFinding[] = []
    const errors: Array<{ route: string; message: string }> = []

    const poolSize = Math.max(1, Math.min(options.concurrency, expandedTargets.length || 1))
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (cursor < expandedTargets.length) {
        const idx = cursor++
        const target = expandedTargets[idx]
        const ctx = target.publicRoute ? publicContext : authContext
        const page = await ctx.newPage()
        try {
          if (target.theme && adapter.applyTheme) {
            await adapter.applyTheme(page, target.theme)
          }
          const targetUrl = `${server.baseUrl}${target.path.startsWith('/') ? target.path : `/${target.path}`}`
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 })
          await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined)
          if (target.interactiveState && adapter.runInteractiveState) {
            await adapter.runInteractiveState(page, target.interactiveState)
          }
          const axeRes = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
          const classified = classifyAxeViolations(axeRes.violations as RawAxeViolation[], {
            route: target.route,
            path: target.path,
            theme: target.theme,
            adminOnly: target.adminOnly,
          })
          wcagFindings.push(...classified.wcagFindings)
          bestPracticeFindings.push(...classified.bestPracticeFindings)
        } catch (err) {
          errors.push({
            route: target.route,
            message: err instanceof Error ? err.message : String(err),
          })
        } finally {
          await page.close()
        }
      }
    }

    await Promise.all(Array.from({ length: poolSize }, () => worker()))
    await authContext.close()
    await publicContext.close()

    const exclusions = safeReadJson<A11yExclusionRule[]>(exclusionsPath) ?? []
    const existingBaseline = safeReadJson<A11yBaselineFile>(baselinePath)
    const generatedAt = new Date().toISOString()

    const report = buildA11yAuditReport({
      generatedAt,
      appVersion: adapter.appVersion,
      themes: activeThemes.map((t) => t.id),
      routesScanned: expandedTargets.length,
      wcagFindings,
      bestPracticeFindings,
      exclusions,
      baseline: options.updateBaseline ? null : existingBaseline,
      errors,
    })

    // Write gitignored reports + rolling archive on full sweeps
    fs.mkdirSync(adapter.paths.reportsDir, { recursive: true })
    const latestJsonPath = path.join(adapter.paths.reportsDir, 'latest.json')
    const latestMdPath = path.join(adapter.paths.reportsDir, 'latest.md')
    const reportMd = renderA11yMarkdownReport(report)
    fs.writeFileSync(latestJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8')
    fs.writeFileSync(latestMdPath, reportMd, 'utf-8')

    if (!options.filter) {
      const archiveDir = path.join(adapter.paths.reportsDir, 'archive')
      fs.mkdirSync(archiveDir, { recursive: true })
      const stamp = generatedAt.replace(/[:.]/g, '-').slice(0, 19)
      fs.writeFileSync(path.join(archiveDir, `${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf-8')
      fs.writeFileSync(path.join(archiveDir, `${stamp}.md`), reportMd, 'utf-8')
      pruneArchiveDir(archiveDir)

      fs.mkdirSync(adapter.paths.baselineDir, { recursive: true })
      if (options.updateBaseline) {
        const baselinePayload: A11yBaselineFile = {
          updatedAt: generatedAt,
          appVersion: adapter.appVersion,
          counts: report.counts,
          fingerprints: report.activeFindings.map((f) => f.fingerprint),
          findings: report.activeFindings,
        }
        fs.writeFileSync(baselinePath, `${JSON.stringify(baselinePayload, null, 2)}\n`, 'utf-8')
        console.log(`[a11y] Updated baseline -> ${baselinePath}`)
      }

      const prevHistory = fs.existsSync(historyPath)
        ? parseA11yHistoryJsonl(fs.readFileSync(historyPath, 'utf-8'))
        : []
      const lastEntry = prevHistory.length > 0 ? prevHistory[prevHistory.length - 1] : null
      const nextEntry = buildA11yHistoryEntry(report)
      if (shouldRecordHistoryEntry(nextEntry, lastEntry, options.record || options.updateBaseline)) {
        fs.appendFileSync(historyPath, `${JSON.stringify(nextEntry)}\n`, 'utf-8')
        const updatedHistory = [...prevHistory, nextEntry]
        fs.writeFileSync(progressPath, renderA11yProgressMarkdown(updatedHistory), 'utf-8')
        console.log(`[a11y] Recorded progress snapshot -> ${progressPath}`)
      }
    }

    console.log(renderA11yTerminalSummary(report))
    return evaluateA11yExitCode(report, options.failOn)
  } finally {
    await browser.close()
    await server.stop()
  }
}
