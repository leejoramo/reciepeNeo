/**
 * @fileoverview JSDoc metadata discovery and execution helpers for `rs_tools`.
 * @internal
 */

import fs from 'node:fs'
import path from 'node:path'

/**
 * Discovered CLI script metadata extracted from JSDoc tags.
 */
export interface ScriptCommand {
  name: string
  category: string
  aliases: string[]
  description: string
  usage: string
  filePath: string
}

const SCRIPTS_DIR = path.resolve(import.meta.dir, '..')

/**
 * Extracts a single JSDoc tag value from a file header comment.
 *
 * @param header - Leading comment text
 * @param tag - JSDoc tag name (without `@`)
 * @returns Trimmed tag text or empty string
 */
function extractTag(header: string, tag: string): string {
  const regex = new RegExp(`@${tag}\\s+([^\\n*]+)`, 'i')
  const match = header.match(regex)
  return match ? match[1].trim() : ''
}

/**
 * Scans `src/scripts/` subdirectories for executable TypeScript commands with JSDoc metadata.
 *
 * @returns Sorted list of discovered ScriptCommand entries
 */
export function scanScriptCommands(): ScriptCommand[] {
  const commands: ScriptCommand[] = []
  const entries = fs.readdirSync(SCRIPTS_DIR, { withFileTypes: true })

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'tools') {
      continue
    }
    const categoryDir = path.join(SCRIPTS_DIR, entry.name)
    const files = fs.readdirSync(categoryDir, { withFileTypes: true })
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.ts')) {
        continue
      }
      const fullPath = path.join(categoryDir, file.name)
      const head = fs.readFileSync(fullPath, 'utf-8').slice(0, 1200)
      if (/@internal\b/.test(head)) {
        continue
      }

      const name = file.name.replace(/\.ts$/, '')
      const category = extractTag(head, 'category') || entry.name
      const aliasRaw = extractTag(head, 'alias')
      const aliases = aliasRaw
        ? aliasRaw
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean)
        : []
      const description = extractTag(head, 'fileoverview') || 'No description provided.'
      const usage = extractTag(head, 'usage') || `rs_tools ${name}`

      commands.push({
        name,
        category,
        aliases,
        description,
        usage,
        filePath: fullPath,
      })
    }
  }

  return commands.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
}

/**
 * Resolves a command by name, alias, or `<category> <name>` pair.
 *
 * @param commands - Discovered commands
 * @param args - CLI arguments
 * @returns Matched command and remaining arguments, or null
 */
export function resolveCommand(
  commands: ScriptCommand[],
  args: string[],
): { command: ScriptCommand; passArgs: string[] } | null {
  if (args.length === 0) {
    return null
  }
  const first = args[0].toLowerCase()
  const direct = commands.find(
    (c) => c.name.toLowerCase() === first || c.aliases.some((a) => a.toLowerCase() === first),
  )
  if (direct) {
    return { command: direct, passArgs: args.slice(1) }
  }

  if (args.length >= 2) {
    const second = args[1].toLowerCase()
    const scoped = commands.find(
      (c) =>
        c.category.toLowerCase() === first &&
        (c.name.toLowerCase() === second || c.aliases.some((a) => a.toLowerCase() === second)),
    )
    if (scoped) {
      return { command: scoped, passArgs: args.slice(2) }
    }
  }

  return null
}

/**
 * Executes a resolved script command in an isolated Bun child process.
 *
 * @param command - Command to execute
 * @param passArgs - Arguments forwarded to the script
 * @returns Exit code
 */
export async function executeCommand(command: ScriptCommand, passArgs: string[]): Promise<number> {
  const proc = Bun.spawn(['bun', command.filePath, ...passArgs], {
    stdio: ['inherit', 'inherit', 'inherit'],
  })
  return proc.exited
}

/**
 * Formats a concise categorized overview of all discovered `rs_tools` commands.
 *
 * @param commands - Discovered commands
 * @returns Formatted help text
 */
export function formatHelpOverview(commands: ScriptCommand[]): string {
  const byCategory = new Map<string, ScriptCommand[]>()
  for (const cmd of commands) {
    const list = byCategory.get(cmd.category) ?? []
    list.push(cmd)
    byCategory.set(cmd.category, list)
  }

  const lines: string[] = ['recipeNeo CLI (`rs_tools`)', '', 'Usage: bun run rs_tools <command> [options]', '']
  for (const [category, list] of byCategory) {
    lines.push(`[${category}]`)
    for (const cmd of list) {
      const aliasNote = cmd.aliases.length > 0 ? ` (aliases: ${cmd.aliases.join(', ')})` : ''
      lines.push(`  ${cmd.name.padEnd(24)} ${cmd.description}${aliasNote}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
