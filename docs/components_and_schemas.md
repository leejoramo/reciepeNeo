# Components, Schema Widgets & Styles Guide

This guide is the developer reference for building views, forms, and content types in **recipeNeo** using our reusable Pug components, schema-driven field widgets, per-render script registry, and modular CSS pipeline.

---

## 1. Reusable Pug Components (`app/src/templates/components/`)

All shared UI components are implemented as Pug mixins in `app/src/templates/components/` and use Blades CSS Light DOM semantics (no Shadow DOM, zero inline `on*` handlers to satisfy strict nonce-based CSP).

| File | Mixin(s) | Purpose | Auto-Loaded Scripts |
| :--- | :--- | :--- | :--- |
| `icon.pug` | `+icon(name, size, cls)` | Accessible inline SVG icons (`edit`, `markdown`, `json`, `print`, `pie-chart`, `chevron-down`, `bell`, `comment`, `clock`, `search`, `menu`) | — |
| `chip.pug` | `+chip(text, opts)` | Semantic pill/tag chip (static, linked, accented, or removable with right-aligned `×`) | — |
| `breadcrumbs.pug` | `+breadcrumbs(items)` | Semantic `<nav aria-label="Breadcrumb">` trail (calls `url()` internally; pass raw paths) | — |
| `editorialBar.pug` | `+editorialBar(ctx)` | Plone Classic contextual editorial bar (`View/Edit/Contents`, `+ Add New`, `Display`, `State`, `Actions`), rendered only for users with editorial powers | — |
| `directoryTree.pug` | `+directoryTree(opts)` | Collapsible left-hand folder tree for `tree` sections using native `<details>`/`<summary>` | — |
| `complianceBanner.pug` | `+complianceBanner(opts)` | Reusable editor-only compliance warning/error banner (`.no-print`) with quick Edit & Audit links | — |
| `actionIconBar.pug` | `+actionIconBar(actions)` | Compact inline icon action bar (`width: auto`) for headers | — |
| `alert.pug` | `+alert(opts)` | Inline status/error alert banner (`role="alert"`) | — |
| `emptyState.pug` | `+emptyState(opts)` | Centered empty-state card with optional CTA link | — |
| `modalDialog.pug` | `+modalDialog(opts)` | Accessible native `<dialog>` wrapper with close button | — |
| `contentHeader.pug` | `+contentHeader(opts)` | Unified content header (title, action icon bar, tags, workflow badge, metadata) | — |
| `entryHeader.pug` | `+entryHeader(opts)` | Shared 2-row journal & document entry header composing `+userPill` (title, status/date, author pill, tags, description, policy dates) | — |
| `contentCard.pug` | `+contentCard(opts)` | Grid card with cropped cover thumbnail (respecting focal point), title, summary, and tags | — |
| `statGrid.pug` | `+statGrid(stats)` | Responsive metric card grid for dashboards & status views | — |
| `pagination.pug` | `+pagination(opts)` | Accessible previous/next + page-count navigation | — |
| `filterBar.pug` | `+filterBar(opts)` | Search/category/tag filter form bar for index pages | — |
| `imageGallery.pug` | `+imageGallery(images, opts)` | Read-only responsive photo card gallery with focal-point framing and lightbox dialog | — |
| `numberStepper.pug` | `+numberStepper(opts)` | Accessible `− [ value ] +` numeric stepper with hidden native spin arrows | `/static/js/number-stepper.js` |
| `scalingControl.pug` | `+scalingControl(opts)` | Collapsible segmented kitchen scaling bar (scale presets, custom multiplier, portion stepper) | `/static/js/scaling-control.js` (and `number-stepper.js` via `+numberStepper`) |
| `workflow.pug` | `+workflowBadge(state)`, `+workflowActions(actions)` | Workflow state pill badge and role-scoped transition submit buttons | — |
| `userAvatar.pug` | `+userAvatar(opts)` | Circular user avatar image or deterministic initials fallback (`sm` 28px or `lg` 96px), used across comments, `/profile`, and `/admin/users` | — |
| `userPill.pug` | `+userPill(opts)` | Standard Avatar + Display Name pill (`<span>` or interactive `<button>`) with optional trailing status slot, used in entry headers, receipts, and recipient pickers | — |
| `recipientPicker.pug` | `+recipientPicker(opts)` | Reusable user & group recipient picker with avatar pills, group chips, and "All Active Users" toggle (shared across Comments and Editors) | `/static/js/recipient-picker.js` |
| `confirmationRequestPanel.pug` | `+confirmationTriggerButton(isPublished)`, `+confirmationDrawer(opts)` | "Publish / Save with Confirmation" trigger button & inline drawer composing `+recipientPicker` | `/static/js/recipient-picker.js` (via `+recipientPicker`) |
| `commentCard.pug` | `+commentCard(comment, opts)` | 3-zone GitHub Discussions-style comment card (header + `Author` badge + `⋯` overflow menu, body + receipts, footer + 4-emoji reaction picker + `Resolve`/`Reopen`) | — |
| `commentsSection.pug` | `+commentsSection(opts)` | 2-level Markdown comment section composing `+userAvatar`, `+commentCard`, and `+commentComposerTrigger` with progressive-disclosure Tiptap composer, `@mention` autocomplete, reply collapsing (>4 replies), and 7-day inline `Resolve`/`Reopen` | `/static/js/tiptap-editor.js`, `/static/js/comments.js` |
| `stockAdjuster.pug` | `+stockAdjuster(opts)` | Reusable unit-smart inventory adjustment widget with Quick Update radio mode (`[ + \| − \| = ] [ qty ] [ unit ▾ ] [ ✓ ]`) that auto-switches between `defaultReceiveUnit` and `defaultCountUnit` across desktop and mobile | `/static/js/stock-adjuster.js` |

> **Available for Future Use — Per-Item Thread Muting:** The Notification Hub already includes full backend, SQLite (`user_muted_targets`), REST API (`POST /api/notifications/mute`), and client handler (`data-action="toggle-mute-thread"` in `comments.ts`) support for muting general comment notifications on a specific content item while allowing direct `@mentions` to break through. The `Mute Thread` UI button is currently omitted from `+commentsSection` to keep the comments header uncluttered, and can be re-enabled in `commentsSection.pug` whenever desired.

### Self-Registering Component Scripts (`useScript`)

Views do **not** need to manually track `<script>` tags for interactive Pug components.

- `pugEngine.ts` injects two per-render helpers into every Pug view:
  - `useScript(path)` — registers a static ES module path (deduplicated per render)
  - `getPageScripts()` — returns all registered script paths for `layout.pug` to emit at the bottom of `<body>` with `type="module"` and `nonce=nonce`
- Components call `useScript(...)` directly inside their mixin:
  ```pug
  - if (typeof useScript === 'function') useScript('/static/js/number-stepper.js')
  ```
- Route handlers can also seed `pageScripts` (for example via `getSchemaWidgetScripts(definition, context)`), which `pugEngine.ts` merges into the same deduplicated per-render `Set`.

---

## 2. Schema-Driven Field Widgets (`app/src/templates/fields/`)

Content types define their metadata (`contentTypeId`, `label`, `pluralLabel`, `defaultView`, `allowedViews`, `editorTemplate`) and form fields in `app/src/modules/<type>/schema.json` (validated against `app/schemas/content-definition.schema.json`) and state transitions in `workflow.md`. `typeRegistry.ts` auto-discovers every module directly from `schema.json`.

> **Mandatory Project Requirement — Unified Server + Client Zod Validation:** Every content-type editor (`editor_recipe.pug`, `content_editor.pug`, and any future form) MUST pass `pageScripts: getSchemaWidgetScripts(schema, context)` and `clientSchemaPayload` (`<script id="form-schema-data" type="application/json">`) with `data-schema-form="true"` on the `<form>` so browser blur/submit validation and server POST validation execute the exact same jitless Zod v4 schema (`src/shared/schema-builder.ts`) with zero duplication.

### Available Widgets

| `widget` value in `schema.json` | Template (`src/templates/fields/`) | Auto-Loaded Script (`WIDGET_SCRIPT_MAP`) | Notes |
| :--- | :--- | :--- | :--- |
| `text`, `number`, `email`, `url`, `date` | `textInput.pug` | — | Standard HTML5 inputs with `wrap_field.pug` label/help/error |
| `textarea` | `textarea.pug` | — | Multi-line text input |
| `select` | `select.pug` | — | Dropdown with static or `dynamicOptions` |
| `checkbox` | `checkbox.pug` | — | Boolean toggle (label inline) |
| `radio` | `radio.pug` | — | Radio group |
| `hidden` | `hidden.pug` | — | Hidden form input |
| `file` | `fileInput.pug` | — | Standard file input |
| `category-select` | `categorySelect.pug` | — | Existing category dropdown + optional "create new category" input |
| `tag-chips` | `tagChips.pug` | `/static/js/tag-chips-editor.js` | Multi-instance tag chip input with datalist autocomplete & readonly mode |
| `scale-presets` | `scalePresets.pug` | `/static/js/scale-presets-editor.js` | Interactive scale multiplier chip builder (e.g. `0.5x`, `1x`, `2x`) |
| `markdown` | `markdownEditor.pug` | — | Raw Markdown textarea |
| `tiptap` | `tiptapEditor.pug` | `/static/js/tiptap-editor.js` | Rich WYSIWYG editor (`DualItalic` preserves `_italics_` vs `*scalable amounts*`) |
| `image-gallery` / `image-dropzone` | `imageGallery.pug` | `/static/js/image-gallery-editor.js` | Multi-image uploader, drag-and-drop, Cover `#1`, focal-point picker, delete/reorder |

> `getSchemaWidgetScripts(definition, context)` inspects only **visible** fields in the current workflow state and always appends `/static/js/client-validation.js`.

### Generic Form Value Extraction (`src/schemaEngine/formValues.ts`)

Avoid hand-writing per-field `String(body.x ?? '')` boilerplate in new content-type routes:

```ts
import { createEmptySchemaValues, extractSchemaFormValues } from '@/schemaEngine/formValues'

// GET /new
const initialValues = createEmptySchemaValues(contentType.definition)

// POST /new or POST /edit
const values = extractSchemaFormValues(contentType.definition, body, {
  category: chosenCategory, // optional derived override
})
```

`extractSchemaFormValues` skips non-scalar upload widgets (`file`, `image-dropzone`, `image-gallery`), normalizes checkboxes to booleans, coerces other fields to strings, and ignores unknown body keys.

---

## 3. Modular CSS Build Pipeline (`app/src/styles/`)

Application styles are authored as modular files under `app/src/styles/` and concatenated in deterministic cascade order into `app/public/css/recipeserver.css` by `bun run build:client` (`src/scripts/build/build-client.ts`).

**Never edit `app/public/css/recipeserver.css` directly** — edit the source files in `app/src/styles/`:

1. `themes.css` — Color tokens and theme overrides (`Light`, `Dark`, `Neo`, `Neo Dark`, `Neo2`, `Neo2 Dark`, `@media (prefers-color-scheme: dark)`)
2. `layout.css` — Skip link, site header/nav, theme toggle, recipe card grid, recipe detail layout, stats/docs/gallery grids, `.sr-only`
3. `components.css` — Chips, scaling highlights, collapsible scaling bar, number stepper, tabs, command palette, alerts, flash banners, form wrappers, workflow badges, inventory & location manager styles
4. `editors.css` — Scale-presets builder, drag-and-drop uploader, Tiptap WYSIWYG editor, photo card gallery editor
5. `print.css` — Clean `@media print` stylesheet
6. Additional module stylesheets discovered automatically in alphabetical order (e.g. `tasks.css` — mobile-first Tasks & Checklists UI, Par check rows, bottom bar, template editor)

> **Blades CSS cascade note:** `blades.min.css` is unlayered, so `recipeserver.css` intentionally remains unlayered and loads after `blades.min.css`.

In development (`bun run dev`), `src/scripts/dev/watch-dev.ts` watches both `src/client/**/*.ts` and `src/styles/**/*.css` and triggers `buildClient()` automatically.

---

## 4. JSDoc & Code Quality Audit (`rs_tools check-jsdoc`)

All exported functions, classes, interfaces, type aliases, and constants in `app/src/` must include JSDoc comments (with `@param` and `@returns` tags on exported functions).

Run the automated audit at any time:

```bash
cd app
bun run rs_tools check-jsdoc
```
