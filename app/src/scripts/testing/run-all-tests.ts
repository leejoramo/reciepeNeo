#!/usr/bin/env bun
/**
 * @fileoverview Master test runner executing client build, typecheck, JSDoc audit, unit, integration, and E2E suites.
 *
 * @category testing
 * @alias test-all, run-tests
 * @usage rs_tools run-all-tests
 */

import path from 'node:path'

const APP_ROOT = path.resolve(import.meta.dir, '../../..')

const skipA11y = process.argv.includes('--skip-a11y')

const steps: Array<{ label: string; cmd: string[] }> = [
  { label: 'Client Build', cmd: ['bun', 'run', 'build:client'] },
  { label: 'Typecheck', cmd: ['bun', 'run', 'typecheck'] },
  { label: 'JSDoc Audit', cmd: ['bun', 'run', 'rs_tools', 'check-jsdoc'] },
  { label: 'Unit Tests', cmd: ['bun', 'run', 'test:unit'] },
  { label: 'Integration Tests', cmd: ['bun', 'run', 'test:integration'] },
  { label: 'Playwright E2E & Accessibility', cmd: ['bun', 'run', 'test:e2e'] },
  ...(skipA11y
    ? []
    : [{ label: 'Accessibility Audit (WCAG 2.1 AA — Advisory)', cmd: ['bun', 'run', 'test:a11y'] }]),
]

async function main(): Promise<void> {
  for (const step of steps) {
    console.log(`\n=== ${step.label} ===`)
    const proc = Bun.spawn(step.cmd, {
      cwd: APP_ROOT,
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    const code = await proc.exited
    if (code !== 0) {
      console.error(`\n[run-all-tests] Failed at step: ${step.label} (exit ${code})`)
      process.exit(code)
    }
  }
  console.log('\nAll test suites passed!')
}

if (import.meta.main) {
  await main()
}
