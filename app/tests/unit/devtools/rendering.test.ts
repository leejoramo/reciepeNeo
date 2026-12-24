import { describe, expect, it } from 'bun:test'
import {
  createPugSourcePlugin,
  deriveComponentClassName,
  injectWidgetMetadata,
} from '@/devtools/core/rendering/pugSourcePlugin'
import { computePageBodyClasses } from '@/devtools/core/rendering/pageBodyClasses'
import { RECIPE_NEO_BODY_CLASS_CONFIG } from '@/devtools/recipeNeoAdapter'
import pug from 'pug'

describe('Devtools Core Rendering: Pug AST Plugin & Body Classes', () => {
  it('derives component classes using configurable classPrefix (rs- and fm-)', () => {
    expect(
      deriveComponentClassName('/repo/app/src/templates/components/editorialBar.pug', {
        repoRoot: '/repo',
        classPrefix: 'rs',
        stripPathPrefix: 'app/src/',
        widgetDirPrefix: 'templates/fields/',
      }),
    ).toBe('rs-editorialBar')

    expect(
      deriveComponentClassName('/repo/app/src/templates/fields/tiptapEditor.pug', {
        repoRoot: '/repo',
        classPrefix: 'rs',
        stripPathPrefix: 'app/src/',
        widgetDirPrefix: 'templates/fields/',
      }),
    ).toBe('rs-widget-tiptapEditor')

    expect(
      deriveComponentClassName('/repo/app/src/templates/header.pug', {
        repoRoot: '/repo',
        classPrefix: 'fm',
        stripPathPrefix: 'app/src/',
        widgetDirPrefix: 'templates/',
        widgetTemplateNames: ['select'],
      }),
    ).toBe('fm-header')
  })

  it('emits component classes without data-src in prod, and both in dev', () => {
    const prodHtml = pug.render('section.box\n  button Go', {
      filename: '/repo/app/src/views/demo.pug',
      plugins: [
        createPugSourcePlugin({
          repoRoot: '/repo',
          classPrefix: 'rs',
          includeComponentClasses: true,
          includeDevDataSrc: false,
        }),
      ],
    })
    expect(prodHtml).toContain('rs-demo')
    expect(prodHtml).not.toContain('data-src=')

    const devHtml = pug.render('section.box\n  button Go', {
      filename: '/repo/app/src/views/demo.pug',
      plugins: [
        createPugSourcePlugin({
          repoRoot: '/repo',
          classPrefix: 'rs',
          includeComponentClasses: true,
          includeDevDataSrc: true,
        }),
      ],
    })
    expect(devHtml).toContain('rs-demo')
    expect(devHtml).toContain('data-src="app/src/views/demo.pug:1"')
    expect(devHtml).toContain('data-src="app/src/views/demo.pug:2"')
  })

  it('injects widget class and dev-only schema metadata onto wrap_field roots', () => {
    const raw = '<div class="field-wrapper rs-widget-wrap-field" id="field_title_wrapper"></div>'
    const prod = injectWidgetMetadata(raw, {
      name: 'title',
      widgetType: 'text',
      classPrefix: 'rs',
      schemaPath: 'app/src/modules/recipes/schema.json',
      includeDevAttrs: false,
      includeWidgetClass: true,
    })
    expect(prod).toContain('rs-widget-text')
    expect(prod).not.toContain('data-field=')

    const dev = injectWidgetMetadata(raw, {
      name: 'title',
      widgetType: 'text',
      classPrefix: 'rs',
      schemaPath: 'app/src/modules/recipes/schema.json',
      includeDevAttrs: true,
      includeWidgetClass: true,
    })
    expect(dev).toContain('rs-widget-text')
    expect(dev).toContain('data-field="title"')
    expect(dev).toContain('data-widget="text"')
    expect(dev).toContain('data-schema="app/src/modules/recipes/schema.json"')
  })

  it('computes semantic body classes for recipeNeo routes and print/error modes', () => {
    expect(
      computePageBodyClasses({ requestPath: '/' }, RECIPE_NEO_BODY_CLASS_CONFIG),
    ).toBe('recipeNeo page-home')
    expect(
      computePageBodyClasses(
        { requestPath: '/recipeNeo/recipes/dessert/creme-brulee/edit', baseURL: '/recipeNeo' },
        RECIPE_NEO_BODY_CLASS_CONFIG,
      ),
    ).toBe('recipeNeo section-recipes mode-edit')
    expect(
      computePageBodyClasses(
        { requestPath: '/admin/accessibility', isPrintMode: true },
        RECIPE_NEO_BODY_CLASS_CONFIG,
      ),
    ).toBe('recipeNeo page-admin admin-accessibility mode-print')
    expect(
      computePageBodyClasses(
        { requestPath: '/missing', statusCode: 404 },
        RECIPE_NEO_BODY_CLASS_CONFIG,
      ),
    ).toBe('recipeNeo page-error error-404')
  })
})
