#!/usr/bin/env bun
/**
 * @fileoverview Creates a local SQLite user with Argon2id password hashing and optional scoped role grant.
 *
 * @category cli
 * @alias add-user, bootstrap-admin
 * @usage rs_tools create-user --username <name> --email <email> --password <pw> [--role "Super User"] [--scope "/"]
 */

import { createUser, grantRole } from '@/auth/rbacService'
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

  if (!username || !email || !password) {
    console.error(
      'Usage: bun run rs_tools create-user --username <name> --email <email> --password <pw> [--role "Super User"] [--scope "/"]',
    )
    process.exit(1)
  }

  runMigrations()
  const user = await createUser({ username, email, displayName, password })
  grantRole('user', user.id, role, scope)
  console.log(`Created user "${user.username}" (id=${user.id}) with role "${role}" on scope "${scope}".`)
}

if (import.meta.main) {
  await main()
}
