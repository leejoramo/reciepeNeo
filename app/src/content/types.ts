/**
 * @file Core TypeScript domain models for recipeNeo's Plone-Lite multi-content-type CMS engine
 * (`_folder.json` configuration, `ViewRegistry`, `ContentTypeRegistry`, `SectionRegistry`,
 * and generic `BundleStorage`).
 */

import type { ContentTypeDefinition, WorkflowDefinition } from '@/schemaEngine/types'

/** Built-in Folder View identifiers (extensible via `ViewRegistry`). */
export type FolderViewId =
  | 'cards'
  | 'list'
  | 'tree'
  | 'journal'
  | 'journal_full'
  | 'default_item'
  | (string & {})

/** Built-in Item View identifiers (extensible via `ViewRegistry`). */
export type ItemViewId = 'document' | 'slideshow' | 'recipe' | 'procedure' | (string & {})

/** How page-bundles are placed on disk inside a top-level section. */
export type PathStrategy = 'category' | 'date' | 'nested'

/** Automatic child sorting rule applied after any explicit pinned `order` array. */
export type FolderSortBy = 'title' | 'date_desc' | 'date_asc' | 'updated_desc'

/** Raw `_folder.json` file format (stored in top-level sections and optional nested sub-folders). */
export interface RawFolderConfig {
  title?: string
  description?: string
  icon?: string
  view?: FolderViewId
  allowedViews?: FolderViewId[]
  pathStrategy?: PathStrategy
  allowedTypes?: string[]
  defaultType?: string
  defaultPage?: string
  sortBy?: FolderSortBy
  order?: string[]
  navOrder?: number
  showInNav?: boolean
}

/** Fully resolved folder configuration after applying defaults and parent-folder inheritance. */
export interface FolderConfig {
  /** Slug of this folder (top-level section ID or nested folder name). */
  id: string
  /** Top-level section ID this folder belongs to. */
  sectionId: string
  /** Relative folder path inside the section (empty string `''` for the section root). */
  relativePath: string
  /** Absolute filesystem path to this folder. */
  dirPath: string
  /** Logical RBAC scope path (e.g. `'/policies'` or `'/policies/food-safety'`). */
  scopePath: string
  title: string
  description: string
  icon: string
  view: FolderViewId
  allowedViews: FolderViewId[]
  pathStrategy: PathStrategy
  allowedTypes: string[]
  defaultType: string
  defaultPage?: string
  sortBy: FolderSortBy
  order: string[]
  navOrder: number
  showInNav: boolean
}

/** Registered reusable View definition in `ViewRegistry`. */
export interface ViewDefinition {
  id: string
  label: string
  description: string
  appliesTo: 'folder' | 'item'
  /** Pug view template path relative to `app/src/views/` (e.g. `'content_view_slideshow.pug'`). */
  template: string
}

/** Pluggable Content Type module registered in `ContentTypeRegistry`. */
export interface ContentTypeModule {
  /** Unique lowercase content type ID (e.g. `'recipe'`, `'blog-entry'`, `'page'`, `'procedure'`). */
  id: string
  label: string
  pluralLabel: string
  defaultView: ItemViewId
  allowedViews: ItemViewId[]
  /** Optional custom editor Pug template (defaults to `'content_editor.pug'`). */
  editorTemplate?: string
  /** Lazy getter returning the parsed `ContentTypeDefinition` from `schema.json`. */
  getSchema: () => ContentTypeDefinition
  /** Lazy getter returning the parsed `WorkflowDefinition` from `workflow.md`. */
  getWorkflow: () => WorkflowDefinition
}

/** Lightweight indexed summary of any page-bundle content item. */
export interface ContentItemSummary {
  sectionId: string
  /** Relative bundle path inside the section (e.g. `'breakfast/blueberry-pancakes'` or `'2026/12/holiday-prep'`). */
  contentId: string
  /** Parent folder path inside the section (e.g. `'breakfast'`, `'2026/12'`, or `''`). */
  folderPath: string
  slug: string
  /** Immutable UUIDv7 identifier persisted in YAML frontmatter (`dc:identifier`). */
  guid?: string
  contentType: string
  title: string
  /** Canonical plain-text description persisted in YAML frontmatter (`dc:description`). */
  description: string
  /** Legacy alias for `description`. */
  summary: string
  status: string
  author: string
  tags: string[]
  /** Creation date `YYYY-MM-DD` in Mountain Time (`dc:created`). */
  created?: string
  publishedAt?: string
  /** Optional attribution or reference source (`dc:source`). */
  source?: string
  updatedAt: string
  view?: ItemViewId
  coverImage?: string
  commentCount: number
  /** Canonical view URL (without APP_PREFIX, e.g. `'/policies/food-safety/allergens'`). */
  pathUrl: string
  scopePath: string
}

/** Full loaded page-bundle item including raw Markdown, schema values, and lossless extras. */
export interface StoredContentItem extends ContentItemSummary {
  filePath: string
  bundleDir: string
  rawMarkdown: string
  revision: string
  values: Record<string, unknown>
  extraFrontmatter: Record<string, unknown>
  extraSections: Array<{ heading: string; key: string; body: string }>
  images: string[]
}

/** Recursive navigation tree node for `tree` sections (`+directoryTree`). */
export interface ContentTreeNode {
  kind: 'folder' | 'item'
  slug: string
  title: string
  pathUrl: string
  relativePath: string
  status?: string
  contentType?: string
  isDefaultPage?: boolean
  children: ContentTreeNode[]
}

/** Result of resolving a URL path inside a section to a Folder or a Page-Bundle item. */
export type ResolvedPathTarget =
  | { kind: 'folder'; folder: FolderConfig; defaultItem?: StoredContentItem }
  | { kind: 'item'; folder: FolderConfig; item: StoredContentItem }
  | { kind: 'not_found' }
