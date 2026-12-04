/**
 * @file Main ElysiaJS server factory & production/dev entrypoint for recipeNeo.
 * Supports optional `APP_PREFIX` (e.g. `/recipeNeo` behind Nginx in dev, `""` in prod).
 */

process.env.TZ = process.env.TZ || 'America/Denver'

import path from 'node:path'
import { html } from '@elysiajs/html'
import { staticPlugin } from '@elysiajs/static'
import { Elysia, redirect } from 'elysia'
import { getConfig } from '@/config'
import { cleanupGitState } from '@/content/gitOperations'
import { runMigrations } from '@/database/migrations'
import { authPlugin } from '@/guards/auth'
import { csrfGuard } from '@/guards/csrf'
import { createLogger, relativePath } from '@/logger'
import { applySecurityHeaders, handleServerErrors } from '@/middleware/securityHeaders'
import { pugPlugin } from '@/rendering/pugEngine'
import { recipesApi } from '@/routes/api/recipesApi'
import { searchApi } from '@/routes/api/searchApi'
import { apiDocsRoute } from '@/routes/apiDocsRoute'
import { webAdminRoutes } from '@/routes/web/admin'
import { webAdminRbacRoutes } from '@/routes/web/adminRbac'
import { webAuthRoutes } from '@/routes/web/auth'
import { webEditorRoutes } from '@/routes/web/editor'
import { webImageRoutes } from '@/routes/web/images'
import { webMainRoutes } from '@/routes/web/main'
import { webRecipeRoutes } from '@/routes/web/recipes'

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

  const prefixedApp = new Elysia({ prefix: config.prefix })
    .use(html())
    .use(
      staticPlugin({
        assets: PUBLIC_DIR,
        prefix: '/static',
      }),
    )
    .use(authPlugin)
    .use(csrfGuard)
    .use(pugPlugin)
    .onAfterHandle(applySecurityHeaders)
    .onError(handleServerErrors)
    .get('/heartbeat', () => ({ status: 'ok', service: 'recipeNeo', prefix: config.prefix || '/' }))
    .use(recipesApi)
    .use(searchApi)
    .use(apiDocsRoute)
    .use(webAuthRoutes)
    .use(webAdminRbacRoutes)
    .use(webMainRoutes)
    .use(webEditorRoutes)
    .use(webImageRoutes)
    .use(webRecipeRoutes)
    .use(webAdminRoutes)

  if (!config.prefix) {
    return prefixedApp
  }

  return new Elysia()
    .get('/heartbeat', () => ({ status: 'ok', service: 'recipeNeo', prefix: config.prefix }))
    .get('/', () => redirect(`${config.prefix}/`))
    .use(prefixedApp)
}

export const mainApp = createApp()

if (import.meta.main) {
  const config = getConfig()
  await cleanupGitState()

  mainApp.listen({ port: config.port, hostname: '0.0.0.0' }, (server) => {
    log.INFO(`recipeNeo started at http://${server.hostname}:${server.port}${config.prefix || '/'}`)
  })
}
