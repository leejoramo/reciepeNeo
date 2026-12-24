/**
 * @file Pure, zero-IO WCAG 2.1 AA Accessibility Audit Analyzer & Report Formatter.
 *
 * Classifies axe-core violations (`wcag21aa` vs `best-practice`), applies transparent
 * wildcard exclusions, performs ratchet baseline diffing (`route::ruleId::selector`),
 * tracks smart history entries, and formats Markdown + aligned terminal reports.
 */

/** Normalized impact severity level from axe-core. */
export type A11yImpact = 'critical' | 'serious' | 'moderate' | 'minor'

/** Classification separating legal/standard WCAG 2.1 AA rules from advisory best practices. */
export type A11yCategory = 'wcag21aa' | 'best-practice'

/** CLI exit-code gate policy for `run-a11y.ts`. */
export type A11yFailOnMode = 'none' | 'critical' | 'serious' | 'new'

/** Raw axe-core violation shape returned by `@axe-core/playwright`. */
export interface RawAxeViolation {
  id: string
  impact?: string | null
  help: string
  helpUrl: string
  tags: string[]
  nodes: Array<{
    target: unknown[]
    html: string
    failureSummary?: string
  }>
}

/** Single flattened accessibility finding on a specific route & selector. */
export interface A11yFinding {
  fingerprint: string
  route: string
  path: string
  theme?: string
  adminOnly?: boolean
  ruleId: string
  impact: A11yImpact
  category: A11yCategory
  help: string
  helpUrl: string
  selector: string
  html: string
  failureSummary: string
}

/** Documented judgment-call exclusion entry stored in `exclusions.json`. */
export interface A11yExclusionRule {
  ruleId: string
  route?: string
  selector?: string
  reason: string
  reviewedBy: string
  reviewedAt: string
}

/** Finding paired with the exclusion rule that waived it. */
export interface ExcludedA11yFinding {
  finding: A11yFinding
  exclusion: A11yExclusionRule
}

/** Baseline diff result comparing active WCAG findings to `baseline.json`. */
export interface A11yBaselineDiff {
  newFindings: A11yFinding[]
  resolvedFingerprints: string[]
  unchangedCount: number
}

/** Aggregated counts by severity & category. */
export interface A11yCounts {
  totalWcag: number
  critical: number
  serious: number
  moderate: number
  minor: number
  bestPractice: number
  excluded: number
  routesScanned: number
}

/** Full structured JSON report persisted to `latest.json` and `archive/`. */
export interface A11yAuditReport {
  generatedAt: string
  appVersion: string
  themes: string[]
  counts: A11yCounts
  activeFindings: A11yFinding[]
  bestPracticeFindings: A11yFinding[]
  excludedFindings: ExcludedA11yFinding[]
  diff: A11yBaselineDiff | null
  errors: Array<{ route: string; message: string }>
}

/** Git-tracked ratchet baseline file (`tests/a11y/baseline.json`). */
export interface A11yBaselineFile {
  updatedAt: string
  appVersion: string
  counts: A11yCounts
  fingerprints: string[]
  findings: A11yFinding[]
}

/** Single JSONL history record stored in `tests/a11y/history.jsonl`. */
export interface A11yHistoryEntry {
  timestamp: string
  appVersion: string
  routesScanned: number
  totalWcag: number
  critical: number
  serious: number
  moderate: number
  minor: number
  bestPractice: number
  excluded: number
  newCount: number
  resolvedCount: number
}

const WCAG_TAGS = new Set(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])

/**
 * Normalizes an optional axe-core impact string into a canonical `A11yImpact`.
 *
 * @param raw - Raw impact value from axe-core
 * @returns Normalized impact severity
 */
export function normalizeImpact(raw?: string | null): A11yImpact {
  if (raw === 'critical' || raw === 'serious' || raw === 'moderate' || raw === 'minor') {
    return raw
  }
  return 'minor'
}

/**
 * Builds a deterministic fingerprint for ratchet baseline comparison.
 *
 * @param route - Logical route identifier (including non-default theme suffix when applicable)
 * @param ruleId - axe-core rule ID
 * @param selector - CSS target selector
 * @returns Deterministic fingerprint string
 */
export function buildFindingFingerprint(route: string, ruleId: string, selector: string): string {
  return `${route}::${ruleId}::${selector}`
}

/**
 * Converts a route wildcard pattern (`*` supported) into a case-insensitive RegExp.
 *
 * @param pattern - Wildcard pattern string
 * @returns Compiled RegExp
 */
function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i')
}

/**
 * Flattens and classifies raw axe-core violations into normalized `A11yFinding` records.
 *
 * @param violations - Raw violations from `axe.run()`
 * @param target - Route metadata (`route`, `path`, optional `theme`, `adminOnly`)
 * @returns Flattened `wcag21aa` and `best-practice` findings
 */
export function classifyAxeViolations(
  violations: RawAxeViolation[],
  target: { route: string; path: string; theme?: string; adminOnly?: boolean },
): { wcagFindings: A11yFinding[]; bestPracticeFindings: A11yFinding[] } {
  const wcagFindings: A11yFinding[] = []
  const bestPracticeFindings: A11yFinding[] = []

  for (const v of violations) {
    const isWcag = v.tags.some((t) => WCAG_TAGS.has(t))
    const category: A11yCategory = isWcag ? 'wcag21aa' : 'best-practice'
    const impact = normalizeImpact(v.impact)

    for (const node of v.nodes) {
      const selector = Array.isArray(node.target)
        ? node.target.map((t) => String(t)).join(' ')
        : ''
      const cleanSelector = selector || '(document)'
      const finding: A11yFinding = {
        fingerprint: buildFindingFingerprint(target.route, v.id, cleanSelector),
        route: target.route,
        path: target.path,
        theme: target.theme,
        adminOnly: target.adminOnly,
        ruleId: v.id,
        impact,
        category,
        help: v.help,
        helpUrl: v.helpUrl,
        selector: cleanSelector,
        html: (node.html || '').slice(0, 320),
        failureSummary: (node.failureSummary || '').trim(),
      }
      if (isWcag) {
        wcagFindings.push(finding)
      } else {
        bestPracticeFindings.push(finding)
      }
    }
  }

  return { wcagFindings, bestPracticeFindings }
}

/**
 * Applies documented judgment-call exclusions transparently so waived findings remain
 * listed in reports rather than silently hidden.
 *
 * @param findings - Active findings list
 * @param exclusions - Rules loaded from `exclusions.json`
 * @returns Remaining active findings and waived finding pairs
 */
export function applyA11yExclusions(
  findings: A11yFinding[],
  exclusions: A11yExclusionRule[],
): { active: A11yFinding[]; excluded: ExcludedA11yFinding[] } {
  if (exclusions.length === 0) {
    return { active: findings, excluded: [] }
  }

  const active: A11yFinding[] = []
  const excluded: ExcludedA11yFinding[] = []

  for (const finding of findings) {
    const match = exclusions.find((rule) => {
      if (rule.ruleId !== finding.ruleId) {
        return false
      }
      if (rule.route && !wildcardToRegex(rule.route).test(finding.route)) {
        return false
      }
      if (rule.selector && !finding.selector.includes(rule.selector)) {
        return false
      }
      return true
    })

    if (match) {
      excluded.push({ finding, exclusion: match })
    } else {
      active.push(finding)
    }
  }

  return { active, excluded }
}

/**
 * Computes ratchet baseline diff (`+new`, `-resolved`, `unchanged`) between active findings
 * and a previously saved baseline.
 *
 * @param activeFindings - Current active WCAG 2.1 AA findings
 * @param baseline - Previously recorded baseline (or null if none)
 * @returns Diff descriptor or null when no baseline exists
 */
export function diffAgainstBaseline(
  activeFindings: A11yFinding[],
  baseline: A11yBaselineFile | null,
): A11yBaselineDiff | null {
  if (!baseline) {
    return null
  }
  const baseSet = new Set(baseline.fingerprints)
  const currSet = new Set(activeFindings.map((f) => f.fingerprint))

  const newFindings = activeFindings.filter((f) => !baseSet.has(f.fingerprint))
  const resolvedFingerprints = baseline.fingerprints.filter((fp) => !currSet.has(fp))
  const unchangedCount = activeFindings.length - newFindings.length

  return { newFindings, resolvedFingerprints, unchangedCount }
}

/**
 * Assembles a complete `A11yAuditReport` from sweep results.
 *
 * @param input - Sweep findings, metadata, exclusions, and optional baseline
 * @returns Structured `A11yAuditReport`
 */
export function buildA11yAuditReport(input: {
  generatedAt: string
  appVersion: string
  themes: string[]
  routesScanned: number
  wcagFindings: A11yFinding[]
  bestPracticeFindings: A11yFinding[]
  exclusions: A11yExclusionRule[]
  baseline: A11yBaselineFile | null
  errors: Array<{ route: string; message: string }>
}): A11yAuditReport {
  const { active, excluded } = applyA11yExclusions(input.wcagFindings, input.exclusions)
  const diff = diffAgainstBaseline(active, input.baseline)

  let critical = 0
  let serious = 0
  let moderate = 0
  let minor = 0
  for (const f of active) {
    if (f.impact === 'critical') {
      critical++
    } else if (f.impact === 'serious') {
      serious++
    } else if (f.impact === 'moderate') {
      moderate++
    } else {
      minor++
    }
  }

  return {
    generatedAt: input.generatedAt,
    appVersion: input.appVersion,
    themes: input.themes,
    counts: {
      totalWcag: active.length,
      critical,
      serious,
      moderate,
      minor,
      bestPractice: input.bestPracticeFindings.length,
      excluded: excluded.length,
      routesScanned: input.routesScanned,
    },
    activeFindings: active,
    bestPracticeFindings: input.bestPracticeFindings,
    excludedFindings: excluded,
    diff,
    errors: input.errors,
  }
}

/**
 * Creates a compact `A11yHistoryEntry` from a completed audit report.
 *
 * @param report - Completed `A11yAuditReport`
 * @returns History entry ready for JSONL appending
 */
export function buildA11yHistoryEntry(report: A11yAuditReport): A11yHistoryEntry {
  return {
    timestamp: report.generatedAt,
    appVersion: report.appVersion,
    routesScanned: report.counts.routesScanned,
    totalWcag: report.counts.totalWcag,
    critical: report.counts.critical,
    serious: report.counts.serious,
    moderate: report.counts.moderate,
    minor: report.counts.minor,
    bestPractice: report.counts.bestPractice,
    excluded: report.counts.excluded,
    newCount: report.diff ? report.diff.newFindings.length : 0,
    resolvedCount: report.diff ? report.diff.resolvedFingerprints.length : 0,
  }
}

/**
 * Determines whether a new history entry should be appended (dedupes unchanged counts).
 *
 * @param next - Candidate history entry
 * @param last - Previous recorded history entry (if any)
 * @param force - Force recording even when counts are unchanged
 * @returns True if `next` should be appended to `history.jsonl`
 */
export function shouldRecordHistoryEntry(
  next: A11yHistoryEntry,
  last: A11yHistoryEntry | null,
  force = false,
): boolean {
  if (force || !last) {
    return true
  }
  return (
    next.totalWcag !== last.totalWcag ||
    next.critical !== last.critical ||
    next.serious !== last.serious ||
    next.moderate !== last.moderate ||
    next.minor !== last.minor ||
    next.bestPractice !== last.bestPractice ||
    next.excluded !== last.excluded
  )
}

/**
 * Parses `history.jsonl` content into structured `A11yHistoryEntry` records.
 *
 * @param rawJsonl - Raw file text
 * @returns Parsed valid history entries in chronological order
 */
export function parseA11yHistoryJsonl(rawJsonl: string): A11yHistoryEntry[] {
  const entries: A11yHistoryEntry[] = []
  for (const line of rawJsonl.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    try {
      const parsed = JSON.parse(trimmed) as A11yHistoryEntry
      if (parsed && typeof parsed.totalWcag === 'number' && typeof parsed.timestamp === 'string') {
        entries.push(parsed)
      }
    } catch {
      // Skip malformed line
    }
  }
  return entries
}

/**
 * Evaluates the CLI exit code under the requested `--fail-on` policy.
 *
 * @param report - Completed audit report
 * @param failOn - Gate policy (`none` always returns 0)
 * @returns Process exit code (`0` or `1`)
 */
export function evaluateA11yExitCode(report: A11yAuditReport, failOn: A11yFailOnMode): number {
  if (failOn === 'none') {
    return 0
  }
  if (failOn === 'critical') {
    return report.counts.critical > 0 ? 1 : 0
  }
  if (failOn === 'serious') {
    return report.counts.critical > 0 || report.counts.serious > 0 ? 1 : 0
  }
  if (failOn === 'new') {
    return report.diff && report.diff.newFindings.length > 0 ? 1 : 0
  }
  return 0
}

/**
 * Formats a concise human-readable terminal summary of an audit report.
 *
 * @param report - Completed audit report
 * @returns Multi-line terminal summary string
 */
export function renderA11yTerminalSummary(report: A11yAuditReport): string {
  const c = report.counts
  const lines = [
    `[a11y] Scanned ${c.routesScanned} target(s) across [${report.themes.join(', ')}]`,
    `[a11y] WCAG 2.1 AA: ${c.totalWcag} (critical=${c.critical}, serious=${c.serious}, moderate=${c.moderate}, minor=${c.minor}) | best-practice=${c.bestPractice} | excluded=${c.excluded}`,
  ]
  if (report.diff) {
    lines.push(
      `[a11y] Baseline diff: +${report.diff.newFindings.length} new, -${report.diff.resolvedFingerprints.length} resolved, ${report.diff.unchangedCount} unchanged`,
    )
  }
  if (report.errors.length > 0) {
    lines.push(`[a11y] Route errors: ${report.errors.length}`)
  }
  return lines.join('\n')
}

/**
 * Renders a full Markdown report suitable for human review and AI agent triage.
 *
 * @param report - Completed `A11yAuditReport`
 * @returns Markdown document string
 */
export function renderA11yMarkdownReport(report: A11yAuditReport): string {
  const c = report.counts
  const lines: string[] = [
    '# Accessibility Audit Report (WCAG 2.1 AA)',
    '',
    `- **Generated:** ${report.generatedAt}`,
    `- **App Version:** ${report.appVersion}`,
    `- **Themes:** ${report.themes.join(', ')}`,
    `- **Targets Scanned:** ${c.routesScanned}`,
    `- **WCAG 2.1 AA Issues:** ${c.totalWcag} (critical: ${c.critical}, serious: ${c.serious}, moderate: ${c.moderate}, minor: ${c.minor})`,
    `- **Best-Practice (informational):** ${c.bestPractice}`,
    `- **Documented Exclusions Applied:** ${c.excluded}`,
    '',
  ]

  if (report.diff) {
    lines.push('## Baseline Diff', '')
    lines.push(`- **New:** +${report.diff.newFindings.length}`)
    lines.push(`- **Resolved:** -${report.diff.resolvedFingerprints.length}`)
    lines.push(`- **Unchanged:** ${report.diff.unchangedCount}`, '')
  }

  lines.push('## Active WCAG 2.1 AA Findings', '')
  if (report.activeFindings.length === 0) {
    lines.push('No active WCAG 2.1 AA violations found. 🎉', '')
  } else {
    const grouped = new Map<string, A11yFinding[]>()
    for (const f of report.activeFindings) {
      const list = grouped.get(f.ruleId) ?? []
      list.push(f)
      grouped.set(f.ruleId, list)
    }
    const sorted = Array.from(grouped.entries()).sort(
      (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
    )
    for (const [ruleId, items] of sorted) {
      const sample = items[0]
      lines.push(`### \`${ruleId}\` (${sample.impact}) — ${items.length} instance(s)`, '')
      lines.push(`${sample.help} — [Deque Docs](${sample.helpUrl})`, '')
      for (const item of items.slice(0, 15)) {
        lines.push(`- **${item.route}** · \`${item.selector}\``)
      }
      if (items.length > 15) {
        lines.push(`- _...and ${items.length - 15} more instance(s)_`)
      }
      lines.push('')
    }
  }

  if (report.excludedFindings.length > 0) {
    lines.push('## Documented Exclusions Applied', '')
    for (const ex of report.excludedFindings) {
      lines.push(
        `- \`${ex.finding.ruleId}\` on **${ex.finding.route}** (\`${ex.finding.selector}\`) — _${ex.exclusion.reason}_ (reviewed by ${ex.exclusion.reviewedBy} on ${ex.exclusion.reviewedAt})`,
      )
    }
    lines.push('')
  }

  if (report.errors.length > 0) {
    lines.push('## Scan Errors', '')
    for (const err of report.errors) {
      lines.push(`- **${err.route}**: ${err.message}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * Renders the git-tracked `progress.md` table from `history.jsonl` entries.
 *
 * @param entries - Chronological history entries
 * @returns Markdown progress table
 */
export function renderA11yProgressMarkdown(entries: A11yHistoryEntry[]): string {
  const lines = [
    '# Accessibility Remediation Progress',
    '',
    '| Date | Version | Targets | WCAG Total | Crit | Ser | Mod | Min | BP | Excl |',
    '| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const e of entries) {
    lines.push(
      `| ${e.timestamp.slice(0, 19).replace('T', ' ')} | ${e.appVersion} | ${e.routesScanned} | ${e.totalWcag} | ${e.critical} | ${e.serious} | ${e.moderate} | ${e.minor} | ${e.bestPractice} | ${e.excluded} |`,
    )
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * Renders an instant zero-browser terminal breakdown of `baseline.json`.
 *
 * @param baseline - Loaded baseline file
 * @returns Formatted terminal report string
 */
export function renderBaselineTerminalReport(baseline: A11yBaselineFile): string {
  const counts = new Map<string, { impact: string; count: number; sample: string }>()
  for (const f of baseline.findings) {
    const prev = counts.get(f.ruleId)
    if (prev) {
      prev.count++
    } else {
      counts.set(f.ruleId, { impact: f.impact, count: 1, sample: f.route })
    }
  }
  const lines = [
    `Baseline updated: ${baseline.updatedAt} (v${baseline.appVersion})`,
    `Targets: ${baseline.counts.routesScanned} | WCAG Total: ${baseline.counts.totalWcag} (crit=${baseline.counts.critical}, ser=${baseline.counts.serious}, mod=${baseline.counts.moderate}, min=${baseline.counts.minor})`,
    '',
  ]
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1].count - a[1].count)
  if (sorted.length === 0) {
    lines.push('No active WCAG 2.1 AA baseline findings.')
  } else {
    for (const [ruleId, info] of sorted) {
      lines.push(`  ${String(info.count).padStart(4)}  ${info.impact.padEnd(8)}  ${ruleId.padEnd(28)}  (e.g. ${info.sample})`)
    }
  }
  return lines.join('\n')
}

/**
 * Renders an instant zero-browser terminal trend table from `history.jsonl`.
 *
 * @param entries - Parsed history entries
 * @returns Formatted terminal history table
 */
export function renderHistoryTerminalReport(entries: A11yHistoryEntry[]): string {
  if (entries.length === 0) {
    return 'No accessibility history entries recorded yet.'
  }
  const lines = [
    'Date                 Version   Targets   WCAG   Crit   Ser   Mod   Min    BP',
    '--------------------------------------------------------------------------',
  ]
  for (const e of entries) {
    const date = e.timestamp.slice(0, 19).replace('T', ' ')
    lines.push(
      `${date.padEnd(20)} ${e.appVersion.slice(0, 8).padEnd(9)} ${String(e.routesScanned).padStart(7)} ${String(e.totalWcag).padStart(6)} ${String(e.critical).padStart(6)} ${String(e.serious).padStart(5)} ${String(e.moderate).padStart(5)} ${String(e.minor).padStart(5)} ${String(e.bestPractice).padStart(5)}`,
    )
  }
  return lines.join('\n')
}
