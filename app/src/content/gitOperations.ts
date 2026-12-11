/**
 * @file Git auto-versioning operations using Bun.spawn (zero shell interpolation).
 * Keeps the content repository clean and commits creates, updates, moves, and deletes.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'

const log = createLogger(relativePath(import.meta.url))
const repoLocks = new Map<string, Promise<unknown>>()

/**
 * Resolves the Git repository root for `startDir`.
 * Returns `startDir` if it directly contains `.git`, or `config.contentDir` when `startDir`
 * is a subdirectory of the unified `/content` repository (never walks up into the app repo).
 *
 * @param startDir - Candidate content or section directory
 * @returns Absolute Git repository root path, or null if not inside a content Git repo
 */
export function findGitRepoRoot(startDir: string): string | null {
  const resolved = path.resolve(startDir)
  if (fs.existsSync(path.join(resolved, '.git'))) {
    return resolved
  }
  const contentRoot = path.resolve(getConfig().contentDir)
  if (
    (resolved === contentRoot || resolved.startsWith(`${contentRoot}${path.sep}`)) &&
    fs.existsSync(path.join(contentRoot, '.git'))
  ) {
    return contentRoot
  }
  return null
}

/**
 * Serializes asynchronous filesystem writes and Git commits for a given repository
 * using a per-repo in-process async mutex queue (prevents `.git/index.lock` races
 * and cross-request commit contamination).
 *
 * @param repoDir - Absolute or relative path to the content repository or section subdirectory
 * @param fn - Critical-section async callback
 * @returns Resolved value from `fn`
 */
export async function withRepoLock<T>(repoDir: string, fn: () => Promise<T>): Promise<T> {
  const key = findGitRepoRoot(repoDir) ?? path.resolve(repoDir)
  const previous = repoLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => next)
  repoLocks.set(key, tail)

  await previous
  try {
    return await fn()
  } finally {
    release()
    if (repoLocks.get(key) === tail) {
      repoLocks.delete(key)
    }
  }
}

/**
 * Result of executing a git CLI command.
 */
export interface GitCommandResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number
}

/**
 * Runs a git command inside `repoDir` without invoking a shell.
 *
 * @param repoDir - Path to the Git repository
 * @param args - Git command arguments
 * @returns GitCommandResult
 */
export async function runGit(repoDir: string, args: string[]): Promise<GitCommandResult> {
  const proc = Bun.spawn(['git', ...args], {
    cwd: repoDir,
    stdout: 'pipe',
    stderr: 'pipe',
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  return {
    ok: exitCode === 0,
    stdout: stdout.trim(),
    stderr: stderr.trim(),
    exitCode,
  }
}

/**
 * Checks whether a directory is a valid Git repository.
 *
 * @param repoDir - Directory path
 * @returns True if `.git` exists
 */
export function isGitRepo(repoDir: string): boolean {
  return fs.existsSync(path.join(repoDir, '.git'))
}

/**
 * Removes stale `.git/index.lock` files on startup if no git process is active.
 *
 * @param repoDir - Optional repository path (defaults to `config.contentDir`)
 */
export async function cleanupGitState(repoDir?: string): Promise<void> {
  const config = getConfig()
  if (!config.gitEnabled) {
    return
  }
  const targetDir = findGitRepoRoot(repoDir ?? config.contentDir)
  if (!targetDir) {
    return
  }

  const lockFile = path.join(targetDir, '.git', 'index.lock')
  if (fs.existsSync(lockFile)) {
    try {
      fs.unlinkSync(lockFile)
      log.WARN(`Removed stale Git lock file: ${lockFile}`)
    } catch (err) {
      log.WARN(`Could not remove Git lock file ${lockFile}`, err)
    }
  }
}

/**
 * Git author override derived from an authenticated user or environment defaults.
 */
export interface GitAuthorInfo {
  authorName?: string
  authorEmail?: string
}

/**
 * Resolves Git commit author metadata from an authenticated user.
 * When `user` is anonymous or absent (e.g. `AUTH_ENABLED=false`), returns an empty object
 * so `gitCommitPaths` falls back to `GIT_USER_NAME` / `GIT_USER_EMAIL` from `.env`.
 *
 * @param user - Optional authenticated user object
 * @returns GitAuthorInfo override
 */
export function resolveGitAuthor(
  user?: { id?: number; username?: string; displayName?: string; email?: string | null } | null,
): GitAuthorInfo {
  if (!user || !user.id || user.id <= 0 || !user.username) {
    return {}
  }
  const authorName = (user.displayName || user.username).trim()
  const authorEmail = (user.email || `${user.username}@localhost`).trim()
  return { authorName, authorEmail }
}

/**
 * Stages one or more paths (files or directories) and commits changes to the content Git repo.
 *
 * @param relativePaths - Paths relative to `repoDir` to stage
 * @param message - Commit message
 * @param options - Optional repoDir and author override
 * @returns True if committed or nothing to commit, false on error
 */
export async function gitCommitPaths(
  relativePaths: string[],
  message: string,
  options: { repoDir?: string; authorName?: string; authorEmail?: string } = {},
): Promise<boolean> {
  const config = getConfig()
  if (!config.gitEnabled) {
    return true
  }
  const baseDir = path.resolve(options.repoDir ?? config.contentDir)
  const gitRoot = findGitRepoRoot(baseDir)
  if (!gitRoot) {
    return true
  }

  const repoRelativePaths = relativePaths.map((rel) =>
    path.relative(gitRoot, path.resolve(baseDir, rel)),
  )

  const addRes = await runGit(gitRoot, ['add', '-A', '--', ...repoRelativePaths])
  if (!addRes.ok) {
    log.WARN(`git add failed: ${addRes.stderr}`)
    return false
  }

  // Check if there are staged changes before committing
  const diffRes = await runGit(gitRoot, ['diff', '--cached', '--quiet'])
  if (diffRes.ok) {
    return true
  }

  const authorName = options.authorName || config.gitUserName
  const authorEmail = options.authorEmail || config.gitUserEmail
  const commitRes = await runGit(gitRoot, [
    '-c',
    `user.name=${authorName}`,
    '-c',
    `user.email=${authorEmail}`,
    'commit',
    '-m',
    message,
  ])

  if (!commitRes.ok) {
    log.WARN(`git commit failed: ${commitRes.stderr}`)
    return false
  }

  log.INFO(`Git committed: ${message}`)
  return true
}
