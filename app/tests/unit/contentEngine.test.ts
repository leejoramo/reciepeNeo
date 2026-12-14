import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resetConfigCache } from '@/config'
import {
  buildBundleContentId,
  buildSectionTree,
  deleteBundleItem,
  getBundleItem,
  listSectionItems,
  resolveSectionPath,
  saveBundleItem,
} from '@/content/bundleStorage'
import {
  getSection,
  isReservedSectionSlug,
  listSections,
  resolveFolderConfig,
  sortFolderChildren,
  writeFolderConfig,
} from '@/content/sectionRegistry'
import { getContentType, listContentTypes, registerContentType } from '@/content/typeRegistry'
import { getView, listViews, resolveEffectiveView } from '@/content/viewRegistry'
import type { AuthUser } from '@/guards/auth'
import { markdownCommentStore } from '@/modules/comments/markdownStore'
import { getContentType as loadSchemaContentType } from '@/schemaEngine/registry'

let tmpContentDir = ''
let prevContentDir: string | undefined
let prevGitEnabled: string | undefined

const superUser: AuthUser = {
  id: 1,
  username: 'lee',
  email: 'lee@example.com',
  displayName: 'Lee',
  groups: ['Administrators'],
  roles: ['Super User'],
  permissions: new Set(['content:read', 'content:create', 'content:edit', 'content:publish', 'content:delete']),
  grants: [
    {
      roleName: 'Super User',
      scopePath: '/',
      permissions: ['content:read', 'content:create', 'content:edit', 'content:publish', 'content:delete'],
    },
  ],
}

const readerUser: AuthUser = {
  id: 2,
  username: 'sarah',
  email: 'sarah@example.com',
  displayName: 'Sarah',
  groups: ['Staff'],
  roles: ['Reader'],
  permissions: new Set(['content:read']),
  grants: [
    {
      roleName: 'Reader',
      scopePath: '/policies',
      permissions: ['content:read'],
    },
  ],
}

describe('Plone-Lite Content Engine (ViewRegistry, TypeRegistry, SectionRegistry, BundleStorage)', () => {
  let prevPageType: ReturnType<typeof getContentType> | undefined

  beforeAll(async () => {
    tmpContentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipeneo-content-engine-'))
    prevContentDir = process.env.CONTENT_DIR
    prevGitEnabled = process.env.GIT_ENABLED
    process.env.CONTENT_DIR = tmpContentDir
    process.env.GIT_ENABLED = 'false'
    resetConfigCache()

    prevPageType = getContentType('page')

    // Register a lightweight test 'page' content type using the existing schema engine
    registerContentType({
      id: 'page',
      label: 'Page',
      pluralLabel: 'Pages',
      defaultView: 'document',
      allowedViews: ['document', 'slideshow'],
      getSchema: () => ({
        ...loadSchemaContentType('recipes').definition,
        id: 'page',
        label: 'Page',
        pluralLabel: 'Pages',
        fields: {
          title: { type: 'string', widget: 'text', label: 'Title', storage: 'title' },
          summary: { type: 'string', widget: 'textarea', label: 'Summary', storage: 'frontmatter', frontmatterKey: 'summary' },
          status: { type: 'string', widget: 'select', label: 'Status', storage: 'frontmatter', frontmatterKey: 'status', default: 'Draft' },
          author: { type: 'string', widget: 'text', label: 'Author', storage: 'frontmatter', frontmatterKey: 'author' },
          body: { type: 'string', widget: 'tiptap', label: 'Body', storage: 'section', sectionHeading: 'Body' },
        },
      }),
      getWorkflow: () => loadSchemaContentType('recipes').workflow,
    })

    // Seed top-level sections: policies (nested tree) and blog (date journal) + reserved slug (ignored)
    await writeFolderConfig(
      path.join(tmpContentDir, 'policies'),
      {
        title: 'Policies & Standards',
        view: 'tree',
        pathStrategy: 'nested',
        allowedTypes: ['page'],
        defaultType: 'page',
        defaultPage: 'welcome',
        sortBy: 'title',
        order: ['welcome', 'food-safety'],
        navOrder: 20,
      },
      'Create policies section',
      undefined,
      tmpContentDir,
    )

    await writeFolderConfig(
      path.join(tmpContentDir, 'policies', 'food-safety'),
      {
        title: 'Food Safety',
        sortBy: 'title',
      },
      'Create food-safety subfolder',
      undefined,
      tmpContentDir,
    )

    await writeFolderConfig(
      path.join(tmpContentDir, 'blog'),
      {
        title: 'Kitchen Blog',
        view: 'journal',
        pathStrategy: 'date',
        allowedTypes: ['page'],
        defaultType: 'page',
        navOrder: 10,
      },
      'Create blog section',
      undefined,
      tmpContentDir,
    )

    // Attempt to place a reserved slug folder — must be ignored by SectionRegistry
    await writeFolderConfig(
      path.join(tmpContentDir, 'admin'),
      { title: 'Hijack Admin', view: 'tree', allowedTypes: ['page'] },
      'Reserved slug test',
      undefined,
      tmpContentDir,
    )
  })

  afterAll(() => {
    if (prevContentDir === undefined) {
      delete process.env.CONTENT_DIR
    } else {
      process.env.CONTENT_DIR = prevContentDir
    }
    if (prevGitEnabled === undefined) {
      delete process.env.GIT_ENABLED
    } else {
      process.env.GIT_ENABLED = prevGitEnabled
    }
    if (prevPageType) {
      registerContentType(prevPageType)
    }
    resetConfigCache()
    fs.rmSync(tmpContentDir, { recursive: true, force: true })
  })

  it('resolves reusable Folder & Item views with validated ?view= preview overrides', () => {
    expect(getView('folder', 'cards')?.label).toBe('Card View')
    expect(getView('folder', 'journal_full')?.template).toBe('content_browse_journal.pug')
    expect(getView('item', 'slideshow')?.label).toBe('Photo Slideshow')
    expect(listViews('item', ['document', 'slideshow']).length).toBe(2)

    // Valid query preview overrides persisted view
    const preview = resolveEffectiveView('item', {
      persistedView: 'document',
      queryView: 'slideshow',
      allowedViews: ['document', 'slideshow'],
      fallbackView: 'document',
    })
    expect(preview.id).toBe('slideshow')

    // Disallowed query preview falls back safely to persisted view
    const blocked = resolveEffectiveView('item', {
      persistedView: 'document',
      queryView: 'recipe',
      allowedViews: ['document', 'slideshow'],
      fallbackView: 'document',
    })
    expect(blocked.id).toBe('document')
  })

  it('registers content types and enforces reserved section slug protection', () => {
    expect(getContentType('recipe')).not.toBeNull()
    expect(listContentTypes().map((t) => t.id)).toContain('recipe')
    expect(isReservedSectionSlug('admin')).toBe(true)
    expect(isReservedSectionSlug('policies')).toBe(false)

    const sections = listSections(tmpContentDir)
    expect(sections.map((s) => s.sectionId)).toEqual(['blog', 'policies'])
    expect(getSection('admin', tmpContentDir)).toBeNull()

    // Nested folder inherits allowedTypes, pathStrategy, and view from parent section
    const policies = getSection('policies', tmpContentDir)!
    const sub = resolveFolderConfig(policies, ['food-safety'])
    expect(sub.title).toBe('Food Safety')
    expect(sub.allowedTypes).toEqual(['page'])
    expect(sub.view).toBe('tree')
    expect(sub.scopePath).toBe('/policies/food-safety')
  })

  it('sorts folder children with pinned order first and sortBy fallback', () => {
    const items = [
      { slug: 'sanitation', title: 'Sanitation' },
      { slug: 'food-safety', title: 'Food Safety' },
      { slug: 'allergens', title: 'Allergens' },
      { slug: 'welcome', title: 'Welcome' },
    ]
    const sorted = sortFolderChildren(items, 'title', ['welcome', 'food-safety'])
    expect(sorted.map((i) => i.slug)).toEqual(['welcome', 'food-safety', 'allergens', 'sanitation'])
  })

  it('computes category, date, and nested bundle paths cleanly', () => {
    expect(buildBundleContentId('category', 'pancakes', { category: 'breakfast' })).toBe(
      'breakfast/pancakes',
    )
    expect(buildBundleContentId('date', 'holiday-prep', { publishedAt: '2026-12-11' })).toBe(
      '2026/12/holiday-prep',
    )
    expect(buildBundleContentId('nested', 'nut-policy', { folderPath: 'food-safety/allergens' })).toBe(
      'food-safety/allergens/nut-policy',
    )
    expect(buildBundleContentId('nested', 'welcome', { folderPath: '' })).toBe('welcome')
  })

  it('saves, reads, moves, builds RBAC trees, supports arbitrary-depth comments, and deletes bundles', async () => {
    // 1. Save default page at section root (1-segment contentId)
    const welcome = await saveBundleItem(
      'policies',
      {
        contentId: 'welcome',
        contentType: 'page',
        values: {
          title: 'Welcome to Policies',
          summary: 'Start here.',
          status: 'Published',
          author: 'lee',
          body: 'Welcome handbook body.',
        },
        commitMessage: 'Add welcome page',
      },
      tmpContentDir,
    )
    expect(welcome.contentId).toBe('welcome')
    expect(welcome.pathUrl).toBe('/policies/welcome')

    // 2. Save nested 3-segment policy page + Draft page
    await saveBundleItem(
      'policies',
      {
        contentId: 'food-safety/allergens/nut-policy',
        contentType: 'page',
        values: {
          title: 'Nut Policy',
          summary: 'Zero peanut cross-contact.',
          status: 'Published',
          author: 'lee',
          body: 'Keep nuts isolated.',
        },
        commitMessage: 'Add nut policy',
      },
      tmpContentDir,
    )

    await saveBundleItem(
      'policies',
      {
        contentId: 'food-safety/draft-memo',
        contentType: 'page',
        values: {
          title: 'Draft Memo',
          summary: 'WIP',
          status: 'Draft',
          author: 'lee',
          body: 'Not ready yet.',
        },
        commitMessage: 'Add draft memo',
      },
      tmpContentDir,
    )

    // 3. Resolve root folder -> includes defaultItem ('welcome')
    const rootTarget = resolveSectionPath('policies', [], tmpContentDir)
    expect(rootTarget.kind).toBe('folder')
    if (rootTarget.kind === 'folder') {
      expect(rootTarget.defaultItem?.slug).toBe('welcome')
    }

    // 4. Resolve nested item
    const itemTarget = resolveSectionPath(
      'policies',
      ['food-safety', 'allergens', 'nut-policy'],
      tmpContentDir,
    )
    expect(itemTarget.kind).toBe('item')
    if (itemTarget.kind === 'item') {
      expect(itemTarget.item.title).toBe('Nut Policy')
    }

    // 5. Permission-filtered tree hides Draft from Reader, shows to Super User
    const readerTree = buildSectionTree('policies', readerUser, tmpContentDir)
    const superTree = buildSectionTree('policies', superUser, tmpContentDir)
    expect(readerTree[0].slug).toBe('welcome')
    expect(readerTree[0].isDefaultPage).toBe(true)
    const foodSafetyReader = readerTree.find((n) => n.slug === 'food-safety')
    const foodSafetySuper = superTree.find((n) => n.slug === 'food-safety')
    expect(foodSafetyReader?.children.map((c) => c.slug)).toEqual(['allergens'])
    expect(foodSafetySuper?.children.map((c) => c.slug)).toContain('draft-memo')

    // 6. Arbitrary-depth comments work on 3-segment nested bundle
    await markdownCommentStore.saveAll(
      'policies',
      'food-safety/allergens/nut-policy',
      [
        {
          id: 'c_nested1',
          timestamp: '2026-12-11 09:00:00',
          author: 'lee',
          bodyMarkdown: 'Nested comment works!',
          mentions: [],
        },
      ],
      'Add nested comment',
    )
    expect(
      markdownCommentStore.list('policies', 'food-safety/allergens/nut-policy').length,
    ).toBe(1)
    expect(getBundleItem('policies', 'food-safety/allergens/nut-policy', tmpContentDir)?.commentCount).toBe(1)

    // 7. Move bundle and verify old path is removed
    await saveBundleItem(
      'policies',
      {
        contentId: 'food-safety/nut-policy',
        oldContentId: 'food-safety/allergens/nut-policy',
        contentType: 'page',
        values: {
          title: 'Nut Policy',
          summary: 'Moved up one level.',
          status: 'Published',
          author: 'lee',
          body: 'Keep nuts isolated.',
        },
        commitMessage: 'Move nut policy',
      },
      tmpContentDir,
    )
    expect(getBundleItem('policies', 'food-safety/allergens/nut-policy', tmpContentDir)).toBeNull()
    expect(getBundleItem('policies', 'food-safety/nut-policy', tmpContentDir)?.summary).toBe(
      'Moved up one level.',
    )

    // 8. List all items and delete
    expect(listSectionItems('policies', tmpContentDir).length).toBe(3)
    expect(await deleteBundleItem('policies', 'food-safety/draft-memo', undefined, tmpContentDir)).toBe(true)
    expect(listSectionItems('policies', tmpContentDir).length).toBe(2)
  })
})
