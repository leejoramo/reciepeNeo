/**
 * @file Pure, browser-and-server-safe evaluator for field-level `visibleIf`, `readonlyIf`,
 * and `requiredIf` rules against workflow state and Plone-Lite user roles.
 */

import type { EvaluationContext, FieldDefinition, StateRoleCondition } from './types'

/**
 * Checks whether a StateRoleCondition map matches the given `{ currentState, userRoles }`.
 * Matching is case-insensitive for both state names and role names, and supports `"*"` wildcards.
 *
 * @param rule - StateRoleCondition map (e.g. `{ "Published": ["*"], "Archived": ["Publisher"] }`)
 * @param ctx - Current workflow state and user roles
 * @returns True if the condition matches
 */
export function matchesStateRoleCondition(
  rule: StateRoleCondition | undefined,
  ctx: EvaluationContext,
): boolean {
  if (!rule) {
    return false
  }
  const normalizedState = ctx.currentState.trim().toLowerCase()
  const normalizedRoles = new Set(ctx.userRoles.map((r) => r.trim().toLowerCase()))

  for (const [stateKey, allowedRoles] of Object.entries(rule)) {
    const keyLower = stateKey.trim().toLowerCase()
    if (keyLower !== '*' && keyLower !== normalizedState) {
      continue
    }
    for (const role of allowedRoles) {
      const roleLower = role.trim().toLowerCase()
      if (roleLower === '*' || normalizedRoles.has(roleLower)) {
        return true
      }
    }
  }
  return false
}

/**
 * Evaluates whether a field should be visible in the current state and role context.
 * Fields without `visibleIf` default to visible (`true`).
 *
 * @param field - FieldDefinition
 * @param ctx - EvaluationContext
 * @returns True if visible
 */
export function isFieldVisible(field: FieldDefinition, ctx: EvaluationContext): boolean {
  if (!field.visibleIf) {
    return true
  }
  return matchesStateRoleCondition(field.visibleIf, ctx)
}

/**
 * Evaluates whether a field should be read-only in the current state and role context.
 *
 * @param field - FieldDefinition
 * @param ctx - EvaluationContext
 * @returns True if read-only
 */
export function isFieldReadonly(field: FieldDefinition, ctx: EvaluationContext): boolean {
  if (!field.readonlyIf) {
    return false
  }
  return matchesStateRoleCondition(field.readonlyIf, ctx)
}

/**
 * Evaluates whether a field is required in the current state and role context.
 * Read-only or hidden fields are never required during submission.
 *
 * @param field - FieldDefinition
 * @param ctx - EvaluationContext
 * @returns True if required
 */
export function isFieldRequired(field: FieldDefinition, ctx: EvaluationContext): boolean {
  if (!isFieldVisible(field, ctx) || isFieldReadonly(field, ctx)) {
    return false
  }
  if (field.requiredIf) {
    return matchesStateRoleCondition(field.requiredIf, ctx)
  }
  return Boolean(field.validation?.required)
}

/**
 * Computes the complete `{ visible, readonly, required }` access flags for a field.
 *
 * @param field - FieldDefinition
 * @param ctx - EvaluationContext
 * @returns Object with `visible`, `readonly`, and `required` booleans
 */
export function evaluateFieldAccess(
  field: FieldDefinition,
  ctx: EvaluationContext,
): { visible: boolean; readonly: boolean; required: boolean } {
  const visible = isFieldVisible(field, ctx)
  const readonly = isFieldReadonly(field, ctx)
  const required = isFieldRequired(field, ctx)
  return { visible, readonly, required }
}
