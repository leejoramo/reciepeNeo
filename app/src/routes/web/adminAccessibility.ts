/**
 * @file Super User Web UI route for `/admin/accessibility` (WCAG 2.1 AA audit dashboard,
 * grouped rule breakdown with 1-click Inspect Example deep-links, progress history, and
 * documented exclusions).
 */

import { Elysia } from 'elysia'
import { getConfig } from '@/config'
import { loadAccessibilityDashboardData } from '@/devtools/core/a11y/a11yReportService'
import { RECIPE_NEO_A11Y_PATHS } from '@/devtools/recipeNeoAdapter'
import { requirePermission } from '@/guards/auth'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router mounted for `/admin/accessibility`.
 */
export const webAdminAccessibilityRoutes = new Elysia().get(
  '/admin/accessibility',
  (ctx) => {
    const config = getConfig()
    const reportData = loadAccessibilityDashboardData(RECIPE_NEO_A11Y_PATHS, {
      baseURL: config.prefix,
      defaultTheme: 'neo',
    })
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('admin_accessibility.pug', {
      title: 'Accessibility Audit (WCAG 2.1 AA)',
      reportData,
      pageScripts: ['/static/js/admin-accessibility.js'],
    })
  },
  { beforeHandle: requirePermission('system:health') },
)
