#!/usr/bin/env bun
/**
 * @fileoverview Audits TypeScript files under `src/` to verify file-level JSDoc headers,
 * JSDoc comments on all exported declarations, and `@param`/`@returns` tags on exported functions.
 *
 * @category testing
 * @alias check-jsdoc, jsdoc
 * @usage rs_tools check-jsdoc
 */

import fs from 'node:fs'
import path from 'node:path'

const SRC_DIR = path.resolve(import.meta.dir, '../..')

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
  return out.sort()
}

function main(): void {
  const files = walkTsFiles(SRC_DIR)
  const missingFileDoc: string[] = []
  const missingExportDoc: Array<{ file: string; line: number; decl: string }> = []
  const missingTags: Array<{ file: string; line: number; decl: string }> = []

  for (const file of files) {
    const rel = path.relative(SRC_DIR, file)
    const content = fs.readFileSync(file, 'utf-8')
    const lines = content.split('\n')

    if (!content.slice(0, 300).includes('/**')) {
      missingFileDoc.push(rel)
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const match = line.match(
        /^export\s+(?:async\s+)?(function|class|interface|type|const)\s+(\w+)/,
      )
      if (!match) {
        continue
      }
      const kind = match[1]
      let hasJsDoc = false
      let docBlock = ''
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        if (lines[j].trim().endsWith('*/')) {
          let k = j
          while (k >= 0 && !lines[k].trim().startsWith('/**')) {
            k--
          }
          if (k >= 0 && lines[k].trim().startsWith('/**')) {
            hasJsDoc = true
            docBlock = lines.slice(k, j + 1).join('\n')
          }
          break
        }
        if (lines[j].trim() && !lines[j].trim().startsWith('// eslint')) {
          break
        }
      }

      if (!hasJsDoc) {
        missingExportDoc.push({ file: rel, line: i + 1, decl: line.trim().slice(0, 80) })
      } else if (kind === 'function') {
        // Inspect full multi-line signature up to `{`
        let sig = line
        for (let s = i + 1; s < Math.min(lines.length, i + 10) && !sig.includes('{'); s++) {
          sig += ' ' + lines[s].trim()
        }
        const hasParams = !/\(\s*\)/.test(sig)
        const isVoid = /\):\s*(?:void|Promise<void>)\s*\{/.test(sig)
        if ((hasParams && !docBlock.includes('@param')) || (!isVoid && !docBlock.includes('@returns'))) {
          missingTags.push({ file: rel, line: i + 1, decl: line.trim().slice(0, 80) })
        }
      }
    }
  }

  const totalIssues = missingFileDoc.length + missingExportDoc.length + missingTags.length
  if (totalIssues === 0) {
    console.log(`[check-jsdoc] ✓ All ${files.length} TypeScript files pass JSDoc checks!`)
    process.exit(0)
  }

  console.error(`[check-jsdoc] Found ${totalIssues} JSDoc issue(s) across ${files.length} files:`)
  for (const f of missingFileDoc) {
    console.error(`  [file] ${f}`)
  }
  for (const item of missingExportDoc) {
    console.error(`  [export] ${item.file}:${item.line}  ${item.decl}`)
  }
  for (const item of missingTags) {
    console.error(`  [tags] ${item.file}:${item.line}  ${item.decl}`)
  }
  process.exit(1)
}

if (import.meta.main) {
  main()
}
