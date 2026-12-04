import { afterAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitCommitPaths, runGit } from '@/content/gitOperations'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import { getSystemSetting, setSystemSetting } from '@/database/systemSettings'

const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-git-test-'))

afterAll(() => {
  closeDatabase()
  fs.rmSync(tmpRepo, { recursive: true, force: true })
})

describe('SQLite Migrations & Git Operations', () => {
  it('runs numbered migrations, seeds RBAC tables, and persists system_settings', () => {
    const db = getDatabase(':memory:')
    const applied = runMigrations(db)
    expect(applied).toContain('001_core_and_rbac.sql')

    // Re-running is idempotent
    expect(runMigrations(db)).toEqual([])

    const roles = db.query<{ name: string }, []>('SELECT name FROM roles ORDER BY name').all()
    const roleNames = roles.map((r) => r.name)
    for (const expectedRole of ['Reader', 'Writer', 'Editor', 'Publisher', 'Super User']) {
      expect(roleNames).toContain(expectedRole)
    }

    const perms = db.query<{ key: string }, []>('SELECT key FROM permissions').all()
    expect(perms.length).toBeGreaterThanOrEqual(7)

    setSystemSetting('site_title', 'recipeNeo Test', 'Test title', db)
    expect(getSystemSetting('site_title', '', db)).toBe('recipeNeo Test')
  })

  it('commits files cleanly inside an isolated Git repo', async () => {
    const prevGit = process.env.GIT_ENABLED
    const prevEnv = process.env.APP_ENV
    process.env.GIT_ENABLED = 'true'
    process.env.APP_ENV = 'development'

    try {
      const initRes = await runGit(tmpRepo, ['init'])
      expect(initRes.ok).toBe(true)

      fs.writeFileSync(path.join(tmpRepo, 'hello.md'), '# Hello\n', 'utf-8')
      const committed = await gitCommitPaths(['hello.md'], 'Add hello recipe', {
        repoDir: tmpRepo,
      })
      expect(committed).toBe(true)

      const logRes = await runGit(tmpRepo, ['log', '-1', '--pretty=%s'])
      expect(logRes.stdout).toBe('Add hello recipe')
    } finally {
      process.env.GIT_ENABLED = prevGit
      process.env.APP_ENV = prevEnv
    }
  })
})
