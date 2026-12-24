import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const CORE_DIR = path.resolve(import.meta.dir, '../../../src/devtools/core')

function walkTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full)
    }
  }
  return out
}

describe('Devtools Core Portability Boundary', () => {
  it('contains zero @/ host imports or relative imports escaping app/src/devtools/core/', () => {
    const files = walkTsFiles(CORE_DIR)
    expect(files.length).toBeGreaterThan(5)

    const violations: string[] = []
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf-8')
      const relFile = path.relative(CORE_DIR, file)
      const importMatches = content.matchAll(/(?:import|export)\s+[^'"]*from\s+['"]([^'"]+)['"]/g)
      for (const m of importMatches) {
        const spec = m[1]
        if (spec.startsWith('@/')) {
          violations.push(`${relFile}: forbidden host import "${spec}"`)
        } else if (spec.startsWith('.')) {
          const resolved = path.resolve(path.dirname(file), spec)
          if (!resolved.startsWith(`${CORE_DIR}${path.sep}`) && resolved !== CORE_DIR) {
            violations.push(`${relFile}: relative import escapes core/ "${spec}"`)
          }
        }
      }
    }

    expect(violations).toEqual([])
  })
})
