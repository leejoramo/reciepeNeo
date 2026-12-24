import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  enqueueEditorOpenRequest,
  findSchemaFieldLine,
  getPendingRequestsSince,
  resetEditorBridgeState,
  validateRepoRelativeFile,
} from '@/devtools/core/server/editorBridgeService'
import {
  handleBridgeOpen,
  handleBridgeStatus,
} from '@/devtools/core/server/editorBridgeHandlers'

describe('Devtools Core Editor Bridge', () => {
  it('finds exact field lines in both "fields" (recipeNeo) and "schema" (formMakerNeo) JSON layouts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-bridge-test-'))
    try {
      const rnSchema = path.join(tmpDir, 'rn-schema.json')
      fs.writeFileSync(
        rnSchema,
        JSON.stringify(
          {
            id: 'recipes',
            metadata: { title: 'Recipes' },
            fields: {
              title: { label: 'Title' },
              ingredients: { label: 'Ingredients', requiredIf: { Published: ['*'] } },
            },
          },
          null,
          2,
        ),
        'utf-8',
      )
      expect(findSchemaFieldLine(rnSchema, 'ingredients', 'fields')).toBe(10)

      const fmSchema = path.join(tmpDir, 'fm-schema.json')
      fs.writeFileSync(
        fmSchema,
        JSON.stringify(
          {
            metadata: { title: 'Travel' },
            schema: {
              school: { label: 'School' },
            },
          },
          null,
          2,
        ),
        'utf-8',
      )
      expect(findSchemaFieldLine(fmSchema, 'school', 'schema')).toBe(6)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects path traversal, absolute paths, and symlink escapes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-bridge-sec-'))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-bridge-out-'))
    try {
      const insideFile = path.join(tmpDir, 'valid.pug')
      const outsideFile = path.join(outsideDir, 'secret.txt')
      fs.writeFileSync(insideFile, 'div ok', 'utf-8')
      fs.writeFileSync(outsideFile, 'nope', 'utf-8')
      const linkPath = path.join(tmpDir, 'escape-link.txt')
      fs.symlinkSync(outsideFile, linkPath)

      expect(validateRepoRelativeFile('../secret.txt', 1, tmpDir).ok).toBe(false)
      expect(validateRepoRelativeFile('/etc/passwd', 1, tmpDir).ok).toBe(false)
      expect(validateRepoRelativeFile('escape-link.txt', 1, tmpDir).ok).toBe(false)
      const ok = validateRepoRelativeFile('valid.pug', 3, tmpDir)
      expect(ok.ok).toBe(true)
      expect(ok.file).toBe('valid.pug')
      expect(ok.line).toBe(3)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('enforces 404 outside development and queues open requests in development', async () => {
    resetEditorBridgeState()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-bridge-hdl-'))
    try {
      fs.writeFileSync(path.join(tmpDir, 'view.pug'), 'h1 Hello', 'utf-8')
      const prodRes = handleBridgeStatus({
        repoRoot: tmpDir,
        schemaFieldsKey: 'fields',
        isDev: () => false,
        bridgeHelpCommand: 'echo hi',
      })
      expect(prodRes.status).toBe(404)

      const devCfg = {
        repoRoot: tmpDir,
        schemaFieldsKey: 'fields',
        isDev: () => true,
        bridgeHelpCommand: 'echo hi',
      }
      const openRes = handleBridgeOpen({ file: 'view.pug', line: 1 }, 'tester', devCfg)
      expect(openRes.status).toBe(200)
      const pending = getPendingRequestsSince(0)
      expect(pending.requests).toHaveLength(1)
      expect(pending.requests[0].file).toBe('view.pug')

      enqueueEditorOpenRequest({ file: 'view.pug', line: 2, requestedBy: 'tester2' })
      expect(getPendingRequestsSince(1).requests).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      resetEditorBridgeState()
    }
  })
})
