import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildA11yAuditReport,
  buildA11yHistoryEntry,
  classifyAxeViolations,
  evaluateA11yExitCode,
  shouldRecordHistoryEntry,
} from '@/devtools/core/a11y/a11yAnalyzer'
import { loadAccessibilityDashboardData } from '@/devtools/core/a11y/a11yReportService'

describe('Devtools Core A11y Analyzer & Report Service', () => {
  it('classifies WCAG vs best-practice, applies exclusions, and diffs ratchet baseline', () => {
    const classified = classifyAxeViolations(
      [
        {
          id: 'color-contrast',
          impact: 'serious',
          help: 'Ensure sufficient contrast',
          helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/color-contrast',
          tags: ['wcag2aa'],
          nodes: [
            { target: ['.btn-muted'], html: '<button class="btn-muted">x</button>' },
            { target: ['.waived'], html: '<span class="waived">w</span>' },
          ],
        },
        {
          id: 'region',
          impact: 'moderate',
          help: 'Use landmark regions',
          helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/region',
          tags: ['best-practice'],
          nodes: [{ target: ['.note'], html: '<div class="note">n</div>' }],
        },
      ],
      { route: 'inventory [neo-dark]', path: '/inventory', theme: 'neo-dark' },
    )

    expect(classified.wcagFindings).toHaveLength(2)
    expect(classified.bestPracticeFindings).toHaveLength(1)

    const report = buildA11yAuditReport({
      generatedAt: '2026-12-24T12:00:00.000Z',
      appVersion: '1.0.0',
      themes: ['neo', 'neo-dark'],
      routesScanned: 2,
      wcagFindings: classified.wcagFindings,
      bestPracticeFindings: classified.bestPracticeFindings,
      exclusions: [
        {
          ruleId: 'color-contrast',
          route: 'inventory*',
          selector: '.waived',
          reason: 'Intentional disabled look',
          reviewedBy: 'Test User',
          reviewedAt: '2026-12-24',
        },
      ],
      baseline: {
        updatedAt: '2026-12-23T00:00:00.000Z',
        appVersion: '1.0.0',
        counts: {
          totalWcag: 1,
          critical: 0,
          serious: 1,
          moderate: 0,
          minor: 0,
          bestPractice: 0,
          excluded: 0,
          routesScanned: 2,
        },
        fingerprints: ['recipes::color-contrast::.old'],
        findings: [],
      },
      errors: [],
    })

    expect(report.counts.totalWcag).toBe(1)
    expect(report.counts.excluded).toBe(1)
    expect(report.diff?.newFindings).toHaveLength(1)
    expect(report.diff?.resolvedFingerprints).toEqual(['recipes::color-contrast::.old'])

    expect(evaluateA11yExitCode(report, 'none')).toBe(0)
    expect(evaluateA11yExitCode(report, 'critical')).toBe(0)
    expect(evaluateA11yExitCode(report, 'serious')).toBe(1)
    expect(evaluateA11yExitCode(report, 'new')).toBe(1)

    const h1 = buildA11yHistoryEntry(report)
    expect(shouldRecordHistoryEntry(h1, h1, false)).toBe(false)
    expect(shouldRecordHistoryEntry(h1, h1, true)).toBe(true)
  })

  it('falls back to baseline.json and builds ?a11yTheme= deep-links for non-default themes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-a11y-svc-'))
    const reportsDir = path.join(tmpDir, 'reports')
    const baselineDir = path.join(tmpDir, 'baseline')
    fs.mkdirSync(baselineDir, { recursive: true })
    try {
      fs.writeFileSync(
        path.join(baselineDir, 'baseline.json'),
        JSON.stringify({
          updatedAt: '2026-12-24T12:00:00.000Z',
          appVersion: '1.0.0',
          counts: {
            totalWcag: 1,
            critical: 0,
            serious: 1,
            moderate: 0,
            minor: 0,
            bestPractice: 0,
            excluded: 0,
            routesScanned: 1,
          },
          fingerprints: ['inventory [neo-dark]::color-contrast::.x'],
          findings: [
            {
              fingerprint: 'inventory [neo-dark]::color-contrast::.x',
              route: 'inventory [neo-dark]',
              path: '/inventory',
              theme: 'neo-dark',
              adminOnly: false,
              ruleId: 'color-contrast',
              impact: 'serious',
              category: 'wcag21aa',
              help: 'Fix contrast',
              helpUrl: 'https://dequeuniversity.com',
              selector: '.x',
              html: '<div class="x"></div>',
              failureSummary: 'Low contrast',
            },
          ],
        }),
        'utf-8',
      )

      const data = loadAccessibilityDashboardData(
        { reportsDir, baselineDir },
        { baseURL: '/recipeNeo', defaultTheme: 'neo' },
      )
      expect(data.source).toBe('baseline')
      expect(data.groupedRules).toHaveLength(1)
      expect(data.groupedRules[0].exampleHref).toBe(
        '/recipeNeo/inventory?a11yInspect=1&a11yRule=color-contrast&a11yTheme=neo-dark',
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
