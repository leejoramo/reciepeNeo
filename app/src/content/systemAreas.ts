/**
 * @file Authoritative System & Tools Area Registry (`systemAreas.ts`).
 *
 * Defines all non-content system areas (Inventory, Stats, Audit, API Docs, Export ZIP,
 * Navigation, Users, Health, Logs), their canonical RBAC scope, required permission,
 * delegation mode (`ladder` | `access` | `role-gated`), navigation placement, and
 * SQLite `system_settings`-backed `showInNav` visibility toggles.
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'
import type { Permission } from '@/guards/auth'

/** Navigation slot where a system area appears when `showInNav` is enabled. */
export type SystemAreaNavLocation = 'utility' | 'tools' | 'footer'

/**
 * How permissions can be delegated directly on a System Area card in `/admin/navigation`:
 * - `'ladder'`: Full `Reader` → `Publisher` role ladder on `scopePath` (e.g. `/inventory`).
 * - `'access'`: Binary tool access — explicit exact-scope `Reader` grant unlocks the tool
 *   (e.g. `/stats`, `/validate-all`, `/api/docs`, `/export-all`) without `/` `Reader` leaking.
 * - `'role-gated'`: Controlled by site-wide administrative roles (`CMS Manager` / `Super User`),
 *   managed via `/admin/users` rather than per-area grants.
 */
export type SystemAreaGrantMode = 'ladder' | 'access' | 'role-gated'

/**
 * Static definition of a registered System or Tool area.
 */
export interface SystemAreaDefinition {
  id: string
  title: string
  route: string
  scopePath: string
  permission: Permission
  icon: string
  description: string
  location: SystemAreaNavLocation
  grantMode: SystemAreaGrantMode
  roleHint?: string
  defaultShowInNav: boolean
}

/**
 * Runtime System Area entry enriched with its persisted `showInNav` flag from `system_settings`.
 */
export interface SystemAreaConfig extends SystemAreaDefinition {
  showInNav: boolean
}

/**
 * Canonical ordered list of all System & Tools areas.
 */
export const SYSTEM_AREAS: readonly SystemAreaDefinition[] = [
  {
    id: 'tasks',
    title: 'Tasks',
    route: '/tasks',
    scopePath: '/tasks',
    permission: 'tasks:read',
    icon: 'check-square',
    description: 'Daily shift checklists, par checks, prep queue, and claimable tasks.',
    location: 'utility',
    grantMode: 'ladder',
    defaultShowInNav: true,
  },
  {
    id: 'inventory',
    title: 'Inventory',
    route: '/inventory',
    scopePath: '/inventory',
    permission: 'inventory:read',
    icon: 'package',
    description: 'Pantry stock levels, receiving, pack conversions, and recipe ingredient sync.',
    location: 'utility',
    grantMode: 'ladder',
    defaultShowInNav: true,
  },
  {
    id: 'stats',
    title: 'Stats',
    route: '/stats',
    scopePath: '/stats',
    permission: 'admin:stats',
    icon: 'bar-chart',
    description: 'Content counts, category breakdowns, and site-wide authoring metrics.',
    location: 'tools',
    grantMode: 'access',
    defaultShowInNav: true,
  },
  {
    id: 'audit',
    title: 'Audit',
    route: '/validate-all',
    scopePath: '/validate-all',
    permission: 'admin:validate',
    icon: 'check-circle',
    description: 'Validate all recipes and content items against schema and compliance rules.',
    location: 'tools',
    grantMode: 'access',
    defaultShowInNav: true,
  },
  {
    id: 'api-docs',
    title: 'API Docs',
    route: '/api/docs',
    scopePath: '/api/docs',
    permission: 'api:docs',
    icon: 'code',
    description: 'Interactive OpenAPI / REST documentation and endpoint reference.',
    location: 'tools',
    grantMode: 'access',
    defaultShowInNav: true,
  },
  {
    id: 'export',
    title: 'Export ZIP',
    route: '/export-all',
    scopePath: '/export-all',
    permission: 'admin:export',
    icon: 'download',
    description: 'Download a full ZIP archive of all repository content and metadata.',
    location: 'footer',
    grantMode: 'access',
    defaultShowInNav: true,
  },
  {
    id: 'navigation',
    title: 'Navigation & Permissions',
    route: '/admin/navigation',
    scopePath: '/admin/navigation',
    permission: 'content:manage',
    icon: 'sliders',
    description: 'Configure content sections, navigation order, visibility, and area permissions.',
    location: 'tools',
    grantMode: 'role-gated',
    roleHint: 'CMS Manager / Super User',
    defaultShowInNav: true,
  },
  {
    id: 'users',
    title: 'Users & Roles',
    route: '/admin/users',
    scopePath: '/admin/users',
    permission: 'admin:users',
    icon: 'users',
    description: 'Manage user accounts, groups, scoped role assignments, and API tokens.',
    location: 'tools',
    grantMode: 'role-gated',
    roleHint: 'CMS Manager / Super User',
    defaultShowInNav: true,
  },
  {
    id: 'health',
    title: 'Server Health',
    route: '/admin/health',
    scopePath: '/admin/health',
    permission: 'system:health',
    icon: 'activity',
    description: 'Disk/inode headroom, CPU, memory, Linux PSI, and rolling HTTP telemetry.',
    location: 'tools',
    grantMode: 'role-gated',
    roleHint: 'Super User only',
    defaultShowInNav: true,
  },
  {
    id: 'accessibility',
    title: 'Accessibility Audit',
    route: '/admin/accessibility',
    scopePath: '/admin/accessibility',
    permission: 'system:health',
    icon: 'eye',
    description: 'WCAG 2.1 AA audit findings, progress history, exclusions, and live visual inspector.',
    location: 'tools',
    grantMode: 'role-gated',
    roleHint: 'Super User only',
    defaultShowInNav: true,
  },
  {
    id: 'logs',
    title: 'App Logs',
    route: '/admin/logs',
    scopePath: '/admin/logs',
    permission: 'system:logs',
    icon: 'file-text',
    description: 'Inspect persisted application warnings/errors, security audit logs, and DB size.',
    location: 'tools',
    grantMode: 'role-gated',
    roleHint: 'Super User only',
    defaultShowInNav: true,
  },
] as const

/**
 * Permissions that support explicit exact-scope `Reader` (or higher) tool delegation
 * (e.g. granting `Reader` on `/stats` unlocks `admin:stats` without `/` `Reader` leaking).
 */
export const BINARY_TOOL_PERMISSIONS: Readonly<Record<string, string>> = {
  'admin:stats': '/stats',
  'admin:validate': '/validate-all',
  'api:docs': '/api/docs',
  'admin:export': '/export-all',
}

const NAV_SETTING_PREFIX = 'nav_show_area_'

function settingKeyForArea(areaId: string): string {
  return `${NAV_SETTING_PREFIX}${areaId}`
}

/**
 * Looks up a static System Area definition by its ID (e.g. `'inventory'`, `'stats'`).
 *
 * @param areaId - System area ID
 * @returns Matching `SystemAreaDefinition` or `undefined`
 */
export function getSystemAreaById(areaId: string): SystemAreaDefinition | undefined {
  const norm = areaId.trim().toLowerCase()
  return SYSTEM_AREAS.find((a) => a.id === norm)
}

/**
 * Looks up a static System Area definition by its normalized scope path (e.g. `'/stats'`).
 *
 * @param scopePath - Scope path string
 * @returns Matching `SystemAreaDefinition` or `undefined`
 */
export function getSystemAreaByScope(scopePath: string): SystemAreaDefinition | undefined {
  const norm = scopePath.trim().replace(/\/+$/, '') || '/'
  return SYSTEM_AREAS.find((a) => a.scopePath === norm)
}

/**
 * Lists all registered System & Tools areas enriched with their persisted `showInNav`
 * setting from `system_settings` (defaulting to each area's `defaultShowInNav`).
 *
 * @param db - Optional SQLite Database instance
 * @returns Ordered array of `SystemAreaConfig` items
 */
export function listSystemAreas(db: Database = getDatabase()): SystemAreaConfig[] {
  const rows = db
    .query<{ key: string; value: string }, [string]>(
      `SELECT key, value FROM system_settings WHERE key LIKE ?`,
    )
    .all(`${NAV_SETTING_PREFIX}%`)

  const overrides = new Map<string, boolean>()
  for (const row of rows) {
    overrides.set(row.key, row.value !== '0' && row.value.toLowerCase() !== 'false')
  }

  return SYSTEM_AREAS.map((area) => {
    const key = settingKeyForArea(area.id)
    const showInNav = overrides.has(key) ? (overrides.get(key) as boolean) : area.defaultShowInNav
    return {
      ...area,
      showInNav,
    }
  })
}

/**
 * Persists the `showInNav` display preference for a System Area in `system_settings`.
 * Note: `showInNav` is strictly a navigation display preference; route RBAC enforcement
 * remains active regardless of navigation visibility.
 *
 * @param areaId - System area ID (must exist in `SYSTEM_AREAS`)
 * @param visible - Whether to show the area in site navigation
 * @param db - Optional SQLite Database instance
 * @returns True if updated, false if `areaId` is unknown
 */
export function setSystemAreaNavVisibility(
  areaId: string,
  visible: boolean,
  db: Database = getDatabase(),
): boolean {
  const area = getSystemAreaById(areaId)
  if (!area) {
    return false
  }
  const key = settingKeyForArea(area.id)
  const val = visible ? '1' : '0'
  db.run(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    [key, val],
  )
  return true
}
