#!/usr/bin/env bun
/**
 * @fileoverview Seeds fake users (`betty`, `veronica`) and test comments with `@mentions`
 * (to each other and `@lee`) for interactive UI/notification testing, and provides `--clean`
 * to remove all seeded test comments (and optionally `--delete-users` to remove the fake accounts).
 *
 * @category cli
 * @alias test-comments, cleanup-test-comments
 * @usage rs_tools seed-test-comments [--seed] [--clean] [--delete-users]
 */

import { createUser, getUserGrants, grantRole } from '@/auth/rbacService'
import { runMigrations } from '@/database/migrations'
import { getDatabase } from '@/database/sqlite'
import type { AuthUser, Permission } from '@/guards/auth'
import { addComment, resolveParentContent } from '@/modules/comments/commentsService'
import { markdownCommentStore } from '@/modules/comments/markdownStore'
import { listRecipeSummaries, updateRecipeCommentCount } from '@/modules/recipes/storage'

const FAKE_USERS = [
  {
    username: 'betty',
    email: 'betty@example.com',
    displayName: 'Betty Cooper',
    password: 'TestPassword123!',
  },
  {
    username: 'veronica',
    email: 'veronica@example.com',
    displayName: 'Veronica Lodge',
    password: 'TestPassword123!',
  },
] as const

const FAKE_USERNAMES = new Set<string>(FAKE_USERS.map((u) => u.username))

/**
 * Ensures a fake test user exists, is active, and has `Writer` access on `/recipes`.
 */
async function ensureFakeUser(spec: (typeof FAKE_USERS)[number]): Promise<AuthUser> {
  const db = getDatabase()
  let row = db
    .query<{ id: number; username: string; email: string; display_name: string }, [string]>(
      'SELECT id, username, email, display_name FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1',
    )
    .get(spec.username)

  if (!row) {
    const created = await createUser({
      username: spec.username,
      email: spec.email,
      displayName: spec.displayName,
      password: spec.password,
    })
    row = {
      id: created.id,
      username: created.username,
      email: created.email,
      display_name: created.display_name,
    }
    console.log(`Created fake user "@${row.username}" (id=${row.id}, password=${spec.password})`)
  } else {
    db.query('UPDATE users SET is_active = 1 WHERE id = ?').run(row.id)
    console.log(`Reusing existing user "@${row.username}" (id=${row.id})`)
  }

  grantRole('user', row.id, 'Writer', '/recipes')
  const { groups, grants } = getUserGrants(row.id)
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name || row.username,
    groups,
    roles: Array.from(new Set(grants.map((g) => g.roleName))),
    permissions: new Set<Permission>(grants.flatMap((g) => g.permissions as Permission[])),
    grants,
  }
}

/**
 * Picks up to two published target recipes (preferring `dessert/creme-brulee` and
 * `main-dish/filled-bell-pepper`) for seeding test comments.
 */
function pickTargetRecipes(): string[] {
  const all = listRecipeSummaries().filter((r) => r.status !== 'Archived')
  const preferred = ['dessert/creme-brulee', 'main-dish/filled-bell-pepper']
  const picked: string[] = []

  for (const id of preferred) {
    if (all.some((r) => `${r.category}/${r.slug}` === id)) {
      picked.push(id)
    }
  }
  for (const r of all) {
    const id = `${r.category}/${r.slug}`
    if (!picked.includes(id)) {
      picked.push(id)
    }
    if (picked.length >= 2) {
      break
    }
  }
  return picked
}

/**
 * Seeds `betty`, `veronica`, and test comments mentioning `@betty`, `@veronica`, and `@lee`.
 */
async function seedTestComments(): Promise<void> {
  const betty = await ensureFakeUser(FAKE_USERS[0])
  const veronica = await ensureFakeUser(FAKE_USERS[1])

  const db = getDatabase()
  const leeRow = db
    .query<{ id: number; username: string }, []>(
      "SELECT id, username FROM users WHERE LOWER(username) = 'lee' AND is_active = 1 LIMIT 1",
    )
    .get()
  if (leeRow) {
    console.log(`Found active user "@${leeRow.username}" (id=${leeRow.id}) — @lee mentions will require acknowledgment.`)
  } else {
    console.log('Note: No active user with username "lee" found in SQLite yet (comments will still include @lee).')
  }

  const targets = pickTargetRecipes()
  if (targets.length === 0) {
    console.error('No non-archived recipes found to comment on.')
    process.exit(1)
  }

  const firstTarget = resolveParentContent('recipes', targets[0])
  const secondTarget = targets[1] ? resolveParentContent('recipes', targets[1]) : firstTarget
  if (!firstTarget || !secondTarget) {
    console.error('Failed to resolve target recipes.')
    process.exit(1)
  }

  const plan: Array<{ user: AuthUser; parent: typeof firstTarget; body: string }> = [
    {
      user: betty,
      parent: firstTarget,
      body: 'Made this last night and it turned out **fantastic**! Hey @veronica did you use fresh herbs or dried?',
    },
    {
      user: veronica,
      parent: firstTarget,
      body: 'I used fresh, @betty — totally worth it. Also @lee should we add a quick tip about prep time?',
    },
    {
      user: betty,
      parent: firstTarget,
      body: 'Good call @veronica! A pinch of _flaky sea salt_ right before serving is also **amazing**.',
    },
    {
      user: veronica,
      parent: secondTarget,
      body: 'Tested a slight variation tonight. @betty and @lee what do you think about making the topping optional?',
    },
    {
      user: betty,
      parent: secondTarget,
      body: 'Love that idea @veronica! Leftovers reheated great at `350°F` for 15 minutes.',
    },
  ]

  let posted = 0
  for (const item of plan) {
    const created = await addComment(item.user, item.parent, item.body)
    posted++
    console.log(`  [${posted}] @${created.author} on ${item.parent.contentId} (${created.id})`)
  }

  console.log('')
  console.log(`Seeded ${posted} test comments across ${new Set(plan.map((p) => p.parent.contentId)).size} recipe(s).`)
  console.log('To remove all test comments later, run:')
  console.log('  bun run rs_tools seed-test-comments --clean')
  console.log('To also remove the fake betty & veronica accounts, run:')
  console.log('  bun run rs_tools seed-test-comments --clean --delete-users')
}

/**
 * Removes all comments and notifications authored by `betty` and `veronica`,
 * deleting empty `comments.md` files and optionally removing the fake user accounts.
 */
async function cleanTestComments(deleteUsers: boolean): Promise<void> {
  const recipes = listRecipeSummaries()
  let removedComments = 0
  let touchedFiles = 0

  for (const recipe of recipes) {
    const contentId = `${recipe.category}/${recipe.slug}`
    const existing = markdownCommentStore.list('recipes', contentId)
    if (existing.length === 0) {
      continue
    }
    const kept = existing.filter((c) => !FAKE_USERNAMES.has(c.author.toLowerCase()))
    const diff = existing.length - kept.length
    if (diff > 0) {
      await markdownCommentStore.saveAll(
        'recipes',
        contentId,
        kept,
        `Clean ${diff} test comment(s) on recipes/${contentId}`,
      )
      updateRecipeCommentCount(contentId, kept.length)
      removedComments += diff
      touchedFiles++
      console.log(`  Removed ${diff} test comment(s) from recipes/${contentId} (${kept.length} remaining)`)
    }
  }

  const db = getDatabase()
  const deletedEvents = db
    .query(
      "DELETE FROM notification_events WHERE LOWER(actor_username) IN ('betty', 'veronica')",
    )
    .run()

  console.log(
    `Cleaned ${removedComments} test comment(s) across ${touchedFiles} recipe(s) and ${deletedEvents.changes} notification event(s).`,
  )

  if (deleteUsers) {
    const fakeRows = db
      .query<{ id: number; username: string }, []>(
        "SELECT id, username FROM users WHERE LOWER(username) IN ('betty', 'veronica')",
      )
      .all()

    for (const u of fakeRows) {
      db.query("DELETE FROM role_grants WHERE principal_type = 'user' AND principal_id = ?").run(u.id)
      db.query('DELETE FROM users WHERE id = ?').run(u.id)
      console.log(`  Deleted fake user "@${u.username}" (id=${u.id})`)
    }
  }
}

async function main(): Promise<void> {
  runMigrations()
  const isClean = process.argv.includes('--clean')
  const deleteUsers = process.argv.includes('--delete-users')

  if (isClean) {
    await cleanTestComments(deleteUsers)
  } else {
    await seedTestComments()
  }
}

if (import.meta.main) {
  await main()
}
