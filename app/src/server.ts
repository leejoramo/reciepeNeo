/**
 * @file Main ElysiaJS server factory & production/dev entrypoint for recipeNeo.
 * Supports optional `APP_PREFIX` (e.g. `/recipeNeo` behind Nginx in dev, `""` in prod).
 */

process.env.TZ = process.env.TZ || 'America/Denver'

import path from 'node:path'
import { html } from '@elysiajs/html'
import { Elysia, redirect } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { cleanupGitState } from '@/content/gitOperations'
import { runMigrations } from '@/database/migrations'
import { authPlugin } from '@/guards/auth'
import { csrfGuard } from '@/guards/csrf'
import { createLogger, registerLogSink, relativePath } from '@/logger'
import { applySecurityHeaders, handleServerErrors } from '@/middleware/securityHeaders'
import { pugPlugin } from '@/rendering/pugEngine'
import { tasksApiRoutes } from '@/modules/tasks/apiRoutes'
import { tasksWebRoutes } from '@/modules/tasks/routes'
import { commentsApi } from '@/routes/api/commentsApi'
import { inventoryApi } from '@/routes/api/inventoryApi'
import { notificationsApi } from '@/routes/api/notificationsApi'
import { recipesApi } from '@/routes/api/recipesApi'
import { searchApi } from '@/routes/api/searchApi'
import { apiDocsRoute } from '@/routes/apiDocsRoute'
import { webAdminRoutes } from '@/routes/web/admin'
import { webAdminAccessibilityRoutes } from '@/routes/web/adminAccessibility'
import { webAdminHealthRoutes } from '@/routes/web/adminHealth'
import { webAdminLogRoutes } from '@/routes/web/adminLogs'
import { webAdminRbacRoutes } from '@/routes/web/adminRbac'
import { webAdminNavigationRoutes } from '@/routes/web/adminNavigation'
import { webAuthRoutes } from '@/routes/web/auth'
import { webEditorRoutes } from '@/routes/web/editor'
import { webImageRoutes } from '@/routes/web/images'
import { webInventoryRoutes } from '@/routes/web/inventory'
import { webMainRoutes } from '@/routes/web/main'
import { webConfirmationRoutes } from '@/routes/web/confirmations'
import { webContentRoutes } from '@/routes/web/contentRoutes'
import { webNotificationRoutes } from '@/routes/web/notifications'
import { webProfileRoutes } from '@/routes/web/profile'
import { webRecipeRoutes } from '@/routes/web/recipes'
import {
  collectSystemHealth,
  evaluateHealthAlerts,
  recordRequestTelemetry,
} from '@/services/healthMonitor'
import { persistAppLog, pruneDatabaseLogs } from '@/services/logStore'
import { createRecipeNeoEditorBridgeRoutes } from '@/devtools/recipeNeoAdapter'
import { resolveSafeContentPath } from '@/utils/pathSafety'

const log = createLogger(relativePath(import.meta.url))
const PUBLIC_DIR = path.resolve(import.meta.dir, '..', 'public')

/**
 * Builds and configures an Elysia application instance.
 * Exported as a factory so integration tests can create isolated app instances cleanly.
 *
 * @returns Configured Elysia application
 */
export function createApp() {
  const config = getConfig()
  runMigrations()
  if (config.appEnv !== 'testing') {
    registerLogSink((level, scope, message, args) => persistAppLog(level, scope, message, args))
    pruneDatabaseLogs()
  }

  const prefixedApp = new Elysia({ prefix: config.prefix })
    .use(html())
    // Serve public/ assets dynamically via Bun.file() so APP_PREFIX and dev hot-rebuilds always work
    .get('/static/*', async ({ params, set }) => {
      const wildcard = (params as { '*': string })['*'] || ''
      let decoded = wildcard
      try {
        decoded = decodeURIComponent(wildcard)
      } catch {
        set.status = 400
        return 'Bad Request'
      }
      let absPath: string
      try {
        absPath = resolveSafeContentPath(PUBLIC_DIR, decoded)
      } catch {
        set.status = 403
        return 'Forbidden'
      }
      const file = Bun.file(absPath)
      if (!(await file.exists())) {
        set.status = 404
        return 'Not Found'
      }
      set.headers['Cache-Control'] =
        config.appEnv === 'development' ? 'no-store' : 'public, max-age=3600'
      return file
    })
    .use(authPlugin)
    .use(csrfGuard)
    .use(pugPlugin)
    .onAfterHandle((ctx) => {
      const status = typeof ctx.set.status === 'number' ? ctx.set.status : 200
      const bytesIn = Number(ctx.request.headers.get('content-length') || 0)
      let bytesOut = Number(ctx.set.headers['content-length'] || ctx.set.headers['Content-Length'] || 0)
      if (!bytesOut && typeof ctx.response === 'string') {
        bytesOut = Buffer.byteLength(ctx.response, 'utf-8')
      }
      recordRequestTelemetry(status, bytesIn, bytesOut)
      return applySecurityHeaders(ctx)
    })
    .onError(handleServerErrors)
    .get('/heartbeat', () => ({ status: 'ok', service: 'recipeNeo', prefix: config.prefix || '/' }))
    .get('/manifest.webmanifest', ({ set }) => {
      set.headers['Content-Type'] = 'application/manifest+json; charset=utf-8'
      set.headers['Cache-Control'] =
        config.appEnv === 'development' ? 'no-store' : 'public, max-age=3600'
      const rootUrl = buildAppUrl('/', config.prefix)
      return JSON.stringify({
        name: 'recipeNeo',
        short_name: 'recipeNeo',
        description: 'RecipeMD & Team Kitchen CMS',
        start_url: rootUrl,
        scope: rootUrl,
        display: 'standalone',
        orientation: 'any',
        background_color: '#f5ecd2',
        theme_color: '#4a3123',
        icons: [
          {
            src: buildAppUrl('/static/icons/icon-192.png', config.prefix),
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: buildAppUrl('/static/icons/icon-512.png', config.prefix),
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: buildAppUrl('/static/icons/icon.svg', config.prefix),
            sizes: 'any',
            type: 'image/svg+xml',
          },
        ],
      })
    })
    .use(recipesApi)
    .use(commentsApi)
    .use(inventoryApi)
    .use(tasksApiRoutes)
    .use(notificationsApi)
    .use(searchApi)
    .use(apiDocsRoute)
    .use(webAuthRoutes)
    .use(webAdminAccessibilityRoutes)
    .use(webAdminHealthRoutes)
    .use(webAdminLogRoutes)
    .use(webAdminRbacRoutes)
    .use(webAdminNavigationRoutes)
    .use(webConfirmationRoutes)
    .use(webNotificationRoutes)
    .use(webProfileRoutes)
    .use(webMainRoutes)
    .use(webEditorRoutes)
    .use(webImageRoutes)
    .use(webInventoryRoutes)
    .use(tasksWebRoutes)
    .use(webRecipeRoutes)
    .use(webAdminRoutes)
    .use(webContentRoutes)

  if (config.appEnv === 'development') {
    prefixedApp.use(createRecipeNeoEditorBridgeRoutes())
  }

  if (!config.prefix) {
    return prefixedApp
  }

  return new Elysia()
    .get('/heartbeat', () => ({ status: 'ok', service: 'recipeNeo', prefix: config.prefix }))
    .get('/', () => redirect(`${config.prefix}/`))
    .use(prefixedApp)
}

if (import.meta.main) {
  const config = getConfig()
  const mainApp = createApp()
  await cleanupGitState()

  // Periodically prune persisted logs and evaluate health alerts
  const pruneTimer = setInterval(() => {
    pruneDatabaseLogs()
  }, 6 * 60 * 60 * 1000)
  pruneTimer.unref?.()

  const healthTimer = setInterval(() => {
    evaluateHealthAlerts(collectSystemHealth())
  }, 15 * 60 * 1000)
  healthTimer.unref?.()

  mainApp.listen({ port: config.port, hostname: '0.0.0.0' }, (server) => {
    log.INFO(`recipeNeo started at http://${server.hostname}:${server.port}${config.prefix || '/'}`)
  })
}
