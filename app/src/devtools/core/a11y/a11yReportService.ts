/**
 * @file Generic Accessibility Dashboard Report Loader.
 * Reads `latest.json` when available, gracefully falling back to git-tracked `baseline.json`
 * on servers without local scan artifacts. Groups findings by rule with 1-click inspect links
 * (including `&a11yTheme=` when a finding occurred under a non-default theme).
 */

import fs from 'node:fs'
import path from 'node:path'
import type { A11yAuditPaths } from '../config'
import {
  type A11yAuditReport,
  type A11yBaselineFile,
  type A11yCounts,
  type A11yExclusionRule,
  type A11yFinding,
  type A11yHistoryEntry,
  type A11yImpact,
  parseA11yHistoryJsonl,
} from './a11yAnalyzer'

/** Grouped rule summary displayed on `/admin/accessibility`. */
export interface A11yGroupedRuleRow {
  ruleId: string
  impact: A11yImpact
  help: string
  helpUrl: string
  count: number
  routes: Array<{
    route: string
    path: string
    theme?: string
    adminOnly: boolean
    selector: string
    inspectHref: string
  }>
  exampleHref: string
  exampleRoute: string
  exampleTheme?: string
}

/** Normalized data contract passed to the Accessibility Admin Dashboard view. */
export interface AccessibilityDashboardData {
  source: 'latest' | 'baseline' | 'none'
  generatedAt: string
  appVersion: string
  themes: string[]
  counts: A11yCounts
  groupedRules: A11yGroupedRuleRow[]
  history: A11yHistoryEntry[]
  exclusions: A11yExclusionRule[]
  diff: {
    newCount: number
    resolvedCount: number
    unchangedCount: number
  } | null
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

function buildInspectHref(
  itemPath: string,
  ruleId: string,
  theme: string | undefined,
  defaultTheme: string | undefined,
  baseURL: string,
): string {
  const cleanBase = baseURL.replace(/\/+$/, '')
  const rawPath = itemPath.startsWith('/') ? itemPath : `/${itemPath}`
  const sep = rawPath.includes('?') ? '&' : '?'
  const themeParam =
    theme && defaultTheme && theme !== defaultTheme
      ? `&a11yTheme=${encodeURIComponent(theme)}`
      : ''
  return `${cleanBase}${rawPath}${sep}a11yInspect=1&a11yRule=${encodeURIComponent(ruleId)}${themeParam}`
}

const IMPACT_ORDER: Record<A11yImpact, number> = {
  critical: 0,
  serious: 1,
  moderate: 2,
  minor: 3,
}

/**
 * Loads dashboard data from `reportsDir/latest.json` (or `baselineDir/baseline.json` fallback),
 * `history.jsonl`, and `exclusions.json`.
 *
 * @param paths - Filesystem paths for reports and git-tracked baselines
 * @param options - Optional base URL prefix and default theme ID
 * @returns Structured `AccessibilityDashboardData`
 */
export function loadAccessibilityDashboardData(
  paths: A11yAuditPaths,
  options: { baseURL?: string; defaultTheme?: string } = {},
): AccessibilityDashboardData {
  const baseURL = options.baseURL ?? ''
  const defaultTheme = options.defaultTheme ?? 'neo'

  const latest = safeReadJson<A11yAuditReport>(path.join(paths.reportsDir, 'latest.json'))
  const baseline = safeReadJson<A11yBaselineFile>(path.join(paths.baselineDir, 'baseline.json'))
  const exclusions =
    safeReadJson<A11yExclusionRule[]>(path.join(paths.baselineDir, 'exclusions.json')) ?? []

  let history: A11yHistoryEntry[] = []
  const historyPath = path.join(paths.baselineDir, 'history.jsonl')
  if (fs.existsSync(historyPath)) {
    try {
      history = parseA11yHistoryJsonl(fs.readFileSync(historyPath, 'utf-8')).reverse()
    } catch {
      history = []
    }
  }

  let source: 'latest' | 'baseline' | 'none' = 'none'
  let generatedAt = ''
  let appVersion = ''
  let themes: string[] = []
  let findings: A11yFinding[] = []
  let counts: A11yCounts = {
    totalWcag: 0,
    critical: 0,
    serious: 0,
    moderate: 0,
    minor: 0,
    bestPractice: 0,
    excluded: 0,
    routesScanned: 0,
  }
  let diff: AccessibilityDashboardData['diff'] = null

  if (latest) {
    source = 'latest'
    generatedAt = latest.generatedAt
    appVersion = latest.appVersion
    themes = latest.themes ?? []
    findings = latest.activeFindings ?? []
    counts = latest.counts
    if (latest.diff) {
      diff = {
        newCount: latest.diff.newFindings.length,
        resolvedCount: latest.diff.resolvedFingerprints.length,
        unchangedCount: latest.diff.unchangedCount,
      }
    }
  } else if (baseline) {
    source = 'baseline'
    generatedAt = baseline.updatedAt
    appVersion = baseline.appVersion
    findings = baseline.findings ?? []
    counts = baseline.counts
    const themeSet = new Set<string>()
    for (const f of findings) {
      if (f.theme) {
        themeSet.add(f.theme)
      }
    }
    themes = Array.from(themeSet)
  }

  const ruleMap = new Map<string, A11yGroupedRuleRow>()
  for (const f of findings) {
    const inspectHref = buildInspectHref(f.path, f.ruleId, f.theme, defaultTheme, baseURL)
    let row = ruleMap.get(f.ruleId)
    if (!row) {
      row = {
        ruleId: f.ruleId,
        impact: f.impact,
        help: f.help,
        helpUrl: f.helpUrl,
        count: 0,
        routes: [],
        exampleHref: inspectHref,
        exampleRoute: f.route,
        exampleTheme: f.theme,
      }
      ruleMap.set(f.ruleId, row)
    }
    row.count++
    row.routes.push({
      route: f.route,
      path: f.path,
      theme: f.theme,
      adminOnly: Boolean(f.adminOnly),
      selector: f.selector,
      inspectHref,
    })
    // Prefer a non-admin example link when available
    if (row.routes.length > 1 && row.routes[0].adminOnly && !f.adminOnly) {
      row.exampleHref = inspectHref
      row.exampleRoute = f.route
      row.exampleTheme = f.theme
    }
  }

  const groupedRules = Array.from(ruleMap.values()).sort(
    (a, b) =>
      IMPACT_ORDER[a.impact] - IMPACT_ORDER[b.impact] ||
      b.count - a.count ||
      a.ruleId.localeCompare(b.ruleId),
  )

  return {
    source,
    generatedAt,
    appVersion,
    themes,
    counts,
    groupedRules,
    history,
    exclusions,
    diff,
  }
}
