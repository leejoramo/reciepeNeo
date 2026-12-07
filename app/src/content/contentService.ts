/**
 * @file Shared Content Service enforcing content-scoped RBAC, workflow state transitions,
 * per-field `readonlyIf` server-side protection, and optimistic concurrency (`baseRevision`).
 * Used by both Web UI and REST API routes so authorization and validation never diverge.
 */

import { computeDocumentRevision } from '@/content/markdownStore'
import {
  type AuthUser,
  canReadContentItem,
  getEffectiveRolesForContent,
  scopeFor,
  userHasPermissionForScope,
} from '@/guards/auth'
import { evaluateFieldAccess } from '@/schemaEngine/fieldAccess'
import type { ContentTypeDefinition, EvaluationContext } from '@/schemaEngine/types'

/**
 * Enforces per-field `readonlyIf` rules on server-side POST/PUT submissions.
 * Any field evaluated as `readonly` for `(currentState, userRoles)` keeps its `storedValues`
 * entry regardless of what the client submitted (prevents crafted POST tampering).
 *
 * @param definition - ContentTypeDefinition from `schema.json`
 * @param context - Evaluation context for the current state and user roles
 * @param incomingValues - Normalized incoming form values
 * @param storedValues - Existing persisted field values (before this edit)
 * @returns Protected field values map
 */
export function applyReadonlyFieldProtection(
  definition: ContentTypeDefinition,
  context: EvaluationContext,
  incomingValues: Record<string, unknown>,
  storedValues: Record<string, unknown>,
): Record<string, unknown> {
  const protectedValues: Record<string, unknown> = { ...incomingValues }
  for (const [name, field] of Object.entries(definition.fields)) {
    const access = evaluateFieldAccess(field, context)
    if (access.readonly && name in storedValues) {
      protectedValues[name] = storedValues[name]
    }
  }
  return protectedValues
}

/**
 * Validates an optimistic-concurrency `baseRevision` token against the current file on disk.
 * When `submittedRevision` is empty/omitted (e.g. automated API clients), returns `true`;
 * when provided, requires an exact match against `computeDocumentRevision(currentRawContent)`.
 *
 * @param submittedRevision - Hidden `baseRevision` value submitted by an editor form
 * @param currentRawContent - Current raw Markdown content on disk
 * @returns True if revision matches (or was not supplied), false on stale conflict
 */
export function isRevisionCurrent(
  submittedRevision: string | undefined,
  currentRawContent: string,
): boolean {
  const clean = (submittedRevision || '').trim()
  if (!clean) {
    return true
  }
  return clean === computeDocumentRevision(currentRawContent)
}

/**
 * Authorizes a category/location move by verifying `content:create` on the destination scope
 * whenever the target category differs from the source category.
 *
 * @param user - Authenticated user
 * @param moduleId - Content module ID (e.g. `'recipes'`)
 * @param oldCategory - Source category slug
 * @param newCategory - Destination category slug
 * @returns True if move is permitted
 */
export function canMoveContentToCategory(
  user: AuthUser | null | undefined,
  moduleId: string,
  oldCategory: string,
  newCategory: string,
): boolean {
  if (oldCategory.trim().toLowerCase() === newCategory.trim().toLowerCase()) {
    return true
  }
  return userHasPermissionForScope(user, 'content:create', scopeFor(moduleId, newCategory))
}

/**
 * Re-export core content-scope authorization primitives so routes import from one choke point.
 */
export { canReadContentItem, getEffectiveRolesForContent, scopeFor, userHasPermissionForScope }
