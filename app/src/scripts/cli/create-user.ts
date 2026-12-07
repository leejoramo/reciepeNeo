#!/usr/bin/env bun
/**
 * @fileoverview Creates a local SQLite user with Argon2id password hashing and optional scoped role grant.
 *
 * @category cli
 * @alias add-user, bootstrap-admin
 * @usage rs_tools create-user --username <name> --email <email> --password <pw> [--role "Super User"] [--scope "/"] [--update]
 */

import { createUser, grantRole, resetUserPassword } from '@/auth/rbacService'
import { runMigrations } from '@/database/migrations'

function getArg(flag: string): string {
  const idx = process.argv.indexOf(flag)
  if (idx === -1 || idx + 1 >= process.argv.length) {
    return ''
  }
  return process.argv[idx + 1]
}

async function main(): Promise<void> {
  const username = getArg('--username')
  const email = getArg('--email')
  const password = getArg('--password')
  const displayName = getArg('--name') || username
  const role = getArg('--role') || 'Super User'
  const scope = getArg('--scope') || '/'
  const shouldUpdate = process.argv.includes('--update')

  if ((!username && !shouldUpdate) || !email || !password) {
    console.error(
      'Usage: bun run rs_tools create-user --username <name> --email <email> --password <pw> [--role "Super User"] [--scope "/"] [--update]',
    )
    process.exit(1)
  }

  runMigrations()
  if (shouldUpdate) {
    const updated = await resetUserPassword(email || username, password)
    if (updated) {
      grantRole('user', updated.id, role, scope)
      console.log(
        `Updated password & enabled local login for "${updated.username}" (id=${updated.id}) with role "${role}" on scope "${scope}".`,
      )
      return
    }
  }

  const user = await createUser({ username, email, displayName, password })
  grantRole('user', user.id, role, scope)
  console.log(`Created user "${user.username}" (id=${user.id}) with role "${role}" on scope "${scope}".`)
}

if (import.meta.main) {
  await main()
}
