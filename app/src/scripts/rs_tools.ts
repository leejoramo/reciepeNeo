#!/usr/bin/env bun
/**
 * @fileoverview Main CLI front-end entrypoint for `rs_tools`.
 * Auto-discovers and dispatches maintenance, build, dev, and test scripts in `src/scripts/`.
 */

import { executeCommand, formatHelpOverview, resolveCommand, scanScriptCommands } from './tools'

const VERSION = '1.0.0'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const commands = scanScriptCommands()

  if (args.includes('--version') || args.includes('-v')) {
    console.log(`rs_tools v${VERSION} (Bun ${Bun.version})`)
    process.exit(0)
  }

  if (args.length === 0 || args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
    console.log(formatHelpOverview(commands))
    process.exit(0)
  }

  const resolved = resolveCommand(commands, args)
  if (!resolved) {
    console.error(`Unknown command: "${args.join(' ')}". Run "bun run rs_tools help" for available commands.`)
    process.exit(1)
  }

  const exitCode = await executeCommand(resolved.command, resolved.passArgs)
  process.exit(exitCode)
}

if (import.meta.main) {
  await main()
}
