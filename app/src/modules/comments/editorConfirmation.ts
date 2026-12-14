/**
 * @file Shared "Require Confirmation on Save" helper for Content & Recipe editors.
 *
 * Parses confirmation picker form fields, excludes the author from group expansions
 * unless explicitly selected, filters recipients against the saved document's actual
 * visibility (`Draft` vs. `Published`), and creates the confirmation comment via `addComment()`.
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'
import type { AuthUser } from '@/guards/auth'
import {
  type AssignableTargetsResult,
  addComment,
  listAssignableTargets,
  type ParentContentInfo,
} from './commentsService'

/**
 * Parsed confirmation request fields from a Content or Recipe editor POST body.
 */
export interface ParsedEditorConfirmation {
  enabled: boolean
  explicitUsernames: string[]
  groupIds: number[]
  customMessage: string
}

/**
 * Outcome summary returned after attempting to attach a Confirmation on save.
 */
export interface EditorConfirmationResult {
  requested: boolean
  created: boolean
  assignedCount: number
  skippedCount: number
  notice?: string
}

function toStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v ?? '').trim()).filter(Boolean)
  }
  if (typeof raw === 'string' && raw.trim()) {
    return [raw.trim()]
  }
  return []
}

/**
 * Lists active users and groups eligible to read Published content in `sectionScope`
 * for rendering the editor's "Require Confirmation on Save" picker.
 *
 * @param sectionScope - Logical section scope path (e.g. `'/recipes'`, `'/policies'`)
 * @param db - Optional SQLite database
 * @returns Assignable users and groups for the picker UI
 */
export function listEditorConfirmationTargets(
  sectionScope: string,
  db: Database = getDatabase(),
): AssignableTargetsResult {
  const normalizedScope = sectionScope.startsWith('/') ? sectionScope : `/${sectionScope}`
  return listAssignableTargets(db, {
    contentType: 'content',
    contentId: normalizedScope,
    title: '',
    scopePath: normalizedScope,
    status: 'Published',
    author: '',
    viewUrl: normalizedScope,
    isArchived: false,
  })
}

/**
 * Parses the "Require Confirmation on Save" form fields from an editor POST body.
 *
 * @param body - Raw parsed form body (URL-encoded or multipart)
 * @returns Normalized `ParsedEditorConfirmation`
 */
export function parseEditorConfirmationForm(
  body: Record<string, unknown>,
): ParsedEditorConfirmation {
  const rawToggle = String(body.confirmOnSave ?? '').trim().toLowerCase()
  const enabled = rawToggle === '1' || rawToggle === 'on' || rawToggle === 'true'
  const explicitUsernames = Array.from(
    new Set(
      toStringArray(body.confirmUsers)
        .map((u) => u.toLowerCase())
        .filter((u) => /^[a-z0-9][a-z0-9._-]{0,31}$/.test(u)),
    ),
  )
  const groupIds = Array.from(
    new Set(
      toStringArray(body.confirmGroups)
        .map((v) => Number.parseInt(v, 10))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  )
  const customMessage =
    typeof body.confirmMessage === 'string' ? body.confirmMessage.trim() : ''

  return {
    enabled,
    explicitUsernames,
    groupIds,
    customMessage,
  }
}

/**
 * Creates a Confirmation comment on a freshly saved/published document when
 * "Require Confirmation on Save" is enabled in the editor.
 *
 * - Expands selected groups into active member usernames, excluding the author
 *   unless the author explicitly selected their own username.
 * - Filters recipients against the saved document's actual readability (`Draft` vs `Published`)
 *   so Readers are never notified about unreadable Drafts.
 * - Uses a sensible default prompt if no custom message was entered.
 *
 * @param input - Author, saved parent metadata, raw form body, create/edit flag, and optional DB
 * @returns `EditorConfirmationResult` describing what was created or skipped
 */
export async function applyEditorConfirmation(input: {
  user: AuthUser | null | undefined
  parent: ParentContentInfo
  body: Record<string, unknown>
  isNew: boolean
  db?: Database
}): Promise<EditorConfirmationResult> {
  const parsed = parseEditorConfirmationForm(input.body)
  if (!parsed.enabled) {
    return { requested: false, created: false, assignedCount: 0, skippedCount: 0 }
  }
  if (!input.user || input.user.id <= 0) {
    return {
      requested: true,
      created: false,
      assignedCount: 0,
      skippedCount: 0,
      notice: 'Confirmation requires an authenticated user account.',
    }
  }
  if (input.parent.status.trim().toLowerCase() !== 'published') {
    return {
      requested: true,
      created: false,
      assignedCount: 0,
      skippedCount: 0,
      notice: 'Confirmation skipped: confirmations are only sent when a document is Published.',
    }
  }

  const db = input.db ?? getDatabase()
  const authorLower = input.user.username.trim().toLowerCase()
  const explicitSet = new Set(parsed.explicitUsernames)
  const candidateSet = new Set<string>(parsed.explicitUsernames)

  if (parsed.groupIds.length > 0) {
    const placeholders = parsed.groupIds.map(() => '?').join(', ')
    const memberRows = db
      .query<{ username: string }, number[]>(
        `SELECT DISTINCT lower(u.username) AS username
         FROM user_groups ug
         JOIN users u ON u.id = ug.user_id
         WHERE ug.group_id IN (${placeholders})
           AND u.is_active = 1`,
      )
      .all(...parsed.groupIds)
    for (const row of memberRows) {
      // Exclude the author from group expansions unless they explicitly checked themselves
      if (row.username === authorLower && !explicitSet.has(authorLower)) {
        continue
      }
      candidateSet.add(row.username)
    }
  }

  const allCandidates = Array.from(candidateSet).sort()
  if (allCandidates.length === 0) {
    return {
      requested: true,
      created: false,
      assignedCount: 0,
      skippedCount: 0,
      notice: 'Confirmation not created: select at least one user or group.',
    }
  }

  // Filter candidates against the saved document's actual visibility (Draft vs Published)
  const readableTargets = listAssignableTargets(db, input.parent)
  const eligibleSet = new Set(readableTargets.users.map((u) => u.username.toLowerCase()))
  const eligibleUsernames = allCandidates.filter((u) => eligibleSet.has(u))
  const skippedCount = allCandidates.length - eligibleUsernames.length
  const isDraft = input.parent.status.trim().toLowerCase() === 'draft'

  if (eligibleUsernames.length === 0) {
    return {
      requested: true,
      created: false,
      assignedCount: 0,
      skippedCount,
      notice: isDraft
        ? 'Confirmation skipped: selected recipients cannot view Draft documents yet.'
        : 'Confirmation skipped: none of the selected recipients have read access to this document.',
    }
  }

  const bodyMarkdown =
    parsed.customMessage ||
    (input.isNew
      ? 'Please review and confirm you have read this document.'
      : 'Please review the recent updates and confirm.')

  await addComment(input.user, input.parent, bodyMarkdown, db, undefined, {
    commentType: 'confirmation',
    targetUsernames: eligibleUsernames,
  })

  const peopleLabel = eligibleUsernames.length === 1 ? '1 person' : `${eligibleUsernames.length} people`
  const skippedSuffix =
    skippedCount > 0
      ? isDraft
        ? ` (${skippedCount} skipped — Draft visibility)`
        : ` (${skippedCount} skipped — no read access)`
      : ''

  return {
    requested: true,
    created: true,
    assignedCount: eligibleUsernames.length,
    skippedCount,
    notice: `Confirmation requested from ${peopleLabel}${skippedSuffix}.`,
  }
}
