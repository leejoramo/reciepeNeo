/**
 * @file API Documentation Dashboard controller (`/api/docs`).
 * Renders Markdown endpoint docs inside a clean semantic master-detail view.
 */

import fs from 'node:fs'
import path from 'node:path'
import { Elysia } from 'elysia'
import { renderMarkdownHtml } from '@/content/markdown'
import { requirePermission } from '@/guards/auth'

/**
 * Metadata entry for an API documentation topic.
 */
export interface ApiDocEntry {
  id: string
  title: string
  method: string
  routePath: string
  filename: string
}

/** Declarative endpoint registry rendered on the interactive `/api/docs` page. */
export const API_DOCS_REGISTRY: ApiDocEntry[] = [
  {
    id: 'recipes',
    title: 'Recipes CRUD API',
    method: 'GET / POST / PUT / DELETE',
    routePath: '/api/recipes',
    filename: 'recipes.md',
  },
  {
    id: 'parser',
    title: 'RecipeMD Parser & Validator',
    method: 'POST',
    routePath: '/api/parse & /api/validate',
    filename: 'parser.md',
  },
  {
    id: 'search',
    title: 'Global Search Index',
    method: 'GET',
    routePath: '/api/search/index',
    filename: 'search.md',
  },
  {
    id: 'comments',
    title: 'Comments & Reactions API',
    method: 'GET / POST / PUT / DELETE',
    routePath: '/api/comments',
    filename: 'comments.md',
  },
  {
    id: 'notifications',
    title: 'Notifications & Atom Feeds',
    method: 'GET / POST',
    routePath: '/api/notifications',
    filename: 'notifications.md',
  },
  {
    id: 'inventory',
    title: 'Inventory & Production API',
    method: 'GET / POST / PUT / PATCH / DELETE',
    routePath: '/api/inventory',
    filename: 'inventory.md',
  },
  {
    id: 'tasks',
    title: 'Tasks & Checklists API',
    method: 'GET / POST / PUT / PATCH / DELETE',
    routePath: '/api/tasks',
    filename: 'tasks.md',
  },
]

const DOCS_DIR = path.resolve(import.meta.dir, 'api', 'docs')

/**
 * Loads and renders a Markdown API doc file to sanitized HTML.
 *
 * @param filename - Markdown filename inside `src/routes/api/docs/`
 * @returns Rendered HTML string
 */
export function loadApiDocHtml(filename: string): string {
  const fullPath = path.join(DOCS_DIR, filename)
  if (!fs.existsSync(fullPath)) {
    return `<p>Documentation file <code>${filename}</code> not found.</p>`
  }
  const md = fs.readFileSync(fullPath, 'utf-8')
  return renderMarkdownHtml(md)
}

/**
 * Elysia router serving `/api/docs`.
 */
export const apiDocsRoute = new Elysia().get(
  '/api/docs',
  (ctx) => {
    const selectedId = typeof ctx.query.doc === 'string' ? ctx.query.doc : API_DOCS_REGISTRY[0].id
    const activeDoc = API_DOCS_REGISTRY.find((d) => d.id === selectedId) ?? API_DOCS_REGISTRY[0]
    const docHtml = loadApiDocHtml(activeDoc.filename)

    const renderPug = (ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string })
      .renderPug
    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('api_docs.pug', {
      title: 'API Documentation',
      docs: API_DOCS_REGISTRY,
      activeDoc,
      docHtml,
    })
  },
  { beforeHandle: requirePermission('api:docs') },
)
