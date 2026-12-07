/**
 * @file Markdown-driven workflow state machine engine (`workflow.md`).
 * Parses optional YAML frontmatter (`name`, `initialState`, `statusField`) and
 * Markdown transition tables (`| Current State | Action | Roles | Next State |`)
 * with Blades CSS button variants (`[primary]`, `[outline]`, `[secondary]`, `[danger]`)
 * and optional `{condition}` tags.
 */

import { parseFrontmatter } from '@/content/frontmatter'
import type { WorkflowDefinition, WorkflowRule } from './types'

const VALID_VARIANTS = new Set(['primary', 'outline', 'secondary', 'danger'])

/** Canonical Plone-Lite role names valid in `workflow.md` and `schema.json` role conditions. */
export const KNOWN_WORKFLOW_ROLES = new Set([
  '*',
  'reader',
  'writer',
  'editor',
  'publisher',
  'super user',
  'owner',
])

/**
 * Validates a parsed `WorkflowDefinition` for structural integrity:
 * - At least one rule and valid `initialState`
 * - Every referenced role matches `KNOWN_WORKFLOW_ROLES` (prevents silent typos like `Publsher`)
 * - No duplicate action IDs within the same `currentState`
 * - Every `nextState` is reachable from `initialState`
 *
 * @param workflow - Parsed WorkflowDefinition to validate
 * @throws Error if any structural or role validation error is found
 */
export function validateWorkflowDefinition(workflow: WorkflowDefinition): void {
  const errors: string[] = []

  if (!workflow.initialState || !workflow.initialState.trim()) {
    errors.push('Workflow is missing a valid initialState')
  }
  if (workflow.rules.length === 0) {
    errors.push(`Workflow "${workflow.name}" defines zero transition rules`)
  }
  if (workflow.states.length > 0 && !workflow.states.includes(workflow.initialState)) {
    errors.push(
      `Workflow "${workflow.name}" initialState "${workflow.initialState}" does not appear in any transition rule`,
    )
  }

  const seenActionsByState = new Map<string, Set<string>>()
  for (const rule of workflow.rules) {
    if (!rule.id) {
      errors.push(`Workflow "${workflow.name}" has a rule with an empty action label`)
    }
    const stateKey = rule.currentState.toLowerCase()
    let seen = seenActionsByState.get(stateKey)
    if (!seen) {
      seen = new Set<string>()
      seenActionsByState.set(stateKey, seen)
    }
    if (seen.has(rule.id)) {
      errors.push(
        `Workflow "${workflow.name}" has duplicate action "${rule.id}" in state "${rule.currentState}"`,
      )
    }
    seen.add(rule.id)

    if (rule.roles.length === 0) {
      errors.push(`Workflow "${workflow.name}" rule "${rule.action}" has no roles`)
    }
    for (const role of rule.roles) {
      if (!KNOWN_WORKFLOW_ROLES.has(role.trim().toLowerCase())) {
        errors.push(
          `Workflow "${workflow.name}" rule "${rule.action}" references unknown role "${role}"`,
        )
      }
    }
  }

  // BFS reachability check from initialState
  if (workflow.initialState && workflow.rules.length > 0) {
    const reachable = new Set<string>([workflow.initialState.toLowerCase()])
    const queue = [workflow.initialState.toLowerCase()]
    while (queue.length > 0) {
      const current = queue.shift()!
      for (const rule of workflow.rules) {
        if (rule.currentState.toLowerCase() === current) {
          const next = rule.nextState.toLowerCase()
          if (!reachable.has(next)) {
            reachable.add(next)
            queue.push(next)
          }
        }
      }
    }
    for (const state of workflow.states) {
      if (!reachable.has(state.toLowerCase())) {
        errors.push(
          `Workflow "${workflow.name}" state "${state}" is unreachable from initialState "${workflow.initialState}"`,
        )
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid workflow.md:\n- ${errors.join('\n- ')}`)
  }
}

/**
 * Generates a deterministic action ID slug from an action label and target state.
 *
 * @param action - Action label (e.g. "Save Draft")
 * @returns Snake-case action ID (e.g. "save_draft")
 */
function toActionId(action: string): string {
  return action
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/**
 * Parses a module's `workflow.md` content into a structured `WorkflowDefinition`.
 *
 * @param markdown - Raw `workflow.md` text
 * @returns Parsed WorkflowDefinition with states and transition rules
 */
export function parseWorkflowMarkdown(markdown: string): WorkflowDefinition {
  const { data, content } = parseFrontmatter(markdown)
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Workflow'
  const statusField =
    typeof data.statusField === 'string' && data.statusField.trim()
      ? data.statusField.trim()
      : 'status'

  const rules: WorkflowRule[] = []
  const stateSet = new Set<string>()

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|') || trimmed.includes(':---') || trimmed.includes('---')) {
      continue
    }

    const parts = trimmed
      .split('|')
      .map((p) => p.trim())
      .filter((p) => p !== '')

    if (parts.length < 4 || parts[0].toLowerCase() === 'current state') {
      continue
    }

    const currentState = parts[0]
    const actionRaw = parts[1]
    const rolesRaw = parts[2]
    const nextState = parts[3]

    const conditionMatch = actionRaw.match(/\{(.*?)\}/)
    const condition = conditionMatch ? conditionMatch[1].trim() : undefined

    const variantMatch = actionRaw.match(/\[(.*?)\]/)
    const rawVariant = variantMatch ? variantMatch[1].trim().toLowerCase() : 'primary'
    const buttonVariant = (
      VALID_VARIANTS.has(rawVariant) ? rawVariant : 'primary'
    ) as WorkflowRule['buttonVariant']

    const actionLabel = actionRaw
      .replace(/\[.*?\]/g, '')
      .replace(/\{.*?\}/g, '')
      .trim()

    const roles = rolesRaw
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean)

    stateSet.add(currentState)
    stateSet.add(nextState)

    rules.push({
      id: toActionId(actionLabel),
      currentState,
      action: actionLabel,
      roles,
      nextState,
      buttonVariant,
      condition,
    })
  }

  const states = Array.from(stateSet)
  const initialState =
    typeof data.initialState === 'string' && data.initialState.trim()
      ? data.initialState.trim()
      : states[0] || 'Draft'

  const workflow: WorkflowDefinition = {
    name,
    initialState,
    statusField,
    states,
    rules,
  }
  validateWorkflowDefinition(workflow)
  return workflow
}

/**
 * Normalizes a raw status string (e.g. from YAML frontmatter) against a workflow's valid states.
 * Missing or unrecognized statuses default safely to `workflow.initialState` (`Draft`).
 *
 * @param workflow - Parsed WorkflowDefinition
 * @param rawStatus - Raw status value from content
 * @returns Canonical workflow state name
 */
export function normalizeWorkflowState(
  workflow: WorkflowDefinition,
  rawStatus: string | null | undefined,
): string {
  if (!rawStatus || !rawStatus.trim()) {
    return workflow.initialState
  }
  const needle = rawStatus.trim().toLowerCase()
  const matched = workflow.states.find((s) => s.toLowerCase() === needle)
  return matched ?? workflow.initialState
}

/**
 * Checks whether a user's roles satisfy a workflow rule's allowed roles.
 *
 * @param ruleRoles - Allowed role names from `workflow.md`
 * @param userRoles - Effective roles held by the user (including dynamic `Owner`)
 * @returns True if authorized
 */
function hasMatchingRole(ruleRoles: string[], userRoles: string[]): boolean {
  const normalizedUser = new Set(userRoles.map((r) => r.trim().toLowerCase()))
  return ruleRoles.some((role) => {
    const lower = role.trim().toLowerCase()
    return lower === '*' || normalizedUser.has(lower)
  })
}

/**
 * Returns all workflow actions permitted from `currentState` for `userRoles`.
 *
 * @param workflow - WorkflowDefinition
 * @param currentState - Current canonical state
 * @param userRoles - Effective user roles
 * @returns Allowed WorkflowRule actions
 */
export function getAllowedActions(
  workflow: WorkflowDefinition,
  currentState: string,
  userRoles: string[],
): WorkflowRule[] {
  const stateLower = currentState.trim().toLowerCase()
  return workflow.rules.filter(
    (rule) =>
      rule.currentState.toLowerCase() === stateLower && hasMatchingRole(rule.roles, userRoles),
  )
}

/**
 * Validates and resolves a submitted workflow action ID from `currentState`.
 *
 * @param workflow - WorkflowDefinition
 * @param currentState - Current canonical state
 * @param actionId - Submitted `_action` ID (or action label)
 * @param userRoles - Effective user roles
 * @returns Matched WorkflowRule or null if invalid/unauthorized
 */
export function resolveWorkflowAction(
  workflow: WorkflowDefinition,
  currentState: string,
  actionId: string | undefined,
  userRoles: string[],
): WorkflowRule | null {
  const allowed = getAllowedActions(workflow, currentState, userRoles)
  if (allowed.length === 0) {
    return null
  }
  if (!actionId || !actionId.trim()) {
    return allowed[0]
  }
  const needle = actionId.trim().toLowerCase()
  return (
    allowed.find(
      (rule) => rule.id.toLowerCase() === needle || rule.action.toLowerCase() === needle,
    ) ?? null
  )
}
