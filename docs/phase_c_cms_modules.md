# Phase C — Future CMS & Personal Hub Modules Plan

This document specifies the architecture, data models, RBAC scopes, and UI patterns for the 5 planned modules in **recipeNeo**.

### Shared Architectural Rules Across All Phase C Modules
- **Authorization:** Every module uses unified Plone-Lite `content:*` powers (`content:read|create|edit|publish|delete`) resolved through `ContentService` against logical `scopeFor(moduleId, ...)` paths.
- **Forms & Validation:** Every module declares a `schema.json` (and `workflow.md` where multi-stage publishing applies), rendering fields via `WIDGET_MANIFEST` + `renderSchemaFields()` and validating with shared jitless Zod (`schema-builder.ts`).
- **Frontend:** 100% **native ESM + `ApiClient`** (zero HTMX, zero inline `on*` handlers, strict nonce CSP).
- **Dates & Times:** All user-facing timestamps rendered in **Mountain Time (`America/Denver`)** via `src/utils/timeZone.ts`.
- **Accessibility:** Every module view must pass unconditional strict `@axe-core/playwright` WCAG 2.1 AA (including `color-contrast`) in `Neo`, `Neo Dark`, `Neo2`, and `Dark`.

---

## 1. Blog / Plain Content Pages (`app/src/modules/blog/`)

- **Storage Backend:** Markdown + Git Named Page-Bundles (`<blogDir>/<category>/<slug>/<slug>.md` + co-located photos) powered directly by the generic lossless **`MarkdownDocumentStore`** (`src/content/markdownStore.ts`) + **`withRepoLock()`** + **`ContentService`**.
- **RBAC Scope:** `/blog`, `/blog/<category>`, `/blog/<category>/<slug>`.
- **Schema (`schema.json`):**
  - `title` (`text`, `storage: "title"`)
  - `category` (`category-select`, `storage: "category"`, e.g. `announcements`, `kitchen-notes`, `guides`)
  - `publishedAt` (`date`, `storage: "frontmatter"`, `frontmatterKey: "published_at"`)
  - `tags` (`tag-chips`, `type: "string[]"`, `storage: "frontmatter"`)
  - `summary` (`textarea`, `storage: "frontmatter"`, `frontmatterKey: "summary"`)
  - `body` (`tiptap`, `storage: "section"`, `sectionHeading: "Body"`, `preset: "rich"`, `H3+` headings)
  - `images` (`image-gallery`, `storage: "attachment"`)
- **Workflow (`workflow.md`):** Same 3-state `Draft` → `Published` → `Archived` lifecycle as Recipes, validated at startup by `validateWorkflowDefinition()`.
- **Views:** Reuses `+contentCard`, `+contentHeader`, `+filterBar`, `+pagination`, `+imageGallery`, and `+workflowActions`. Sorted reverse-chronologically by `published_at` (with fallback to `updatedAt`).

---

## 2. Comments & Notification Hub (`app/src/modules/comments/`, `app/src/modules/notifications/`) — ✅ Implemented

- **Storage Backend:** Git-backed sibling `comments.md` files (co-located inside each recipe page-bundle) paired with SQLite Notification Hub (`004_notifications_and_mentions.sql`) and user avatars (`005_user_avatars.sql`).
- **Features Shipped:** GitHub Discussions-inspired 2-level threading (top-level + flat 1-level replies), inline `{avatar} username` `@mention` pills with explicit acknowledgment (`needs_ack`), 4-emoji single-choice reactions (`👍`, `❤️`, `🎉`, `👀`), `Author` badge, `⋯` overflow menu (`Copy link`, `Edit`, `Delete` with cascade), 7-day inline `Resolve`/`Reopen`, reply collapsing (>4 replies), per-item mute backend, and private revocable Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`).
- **UI:** Modular Pug components (`+userAvatar`, `+commentCard`, `+commentsSection`) + split client ESM modules (`src/client/comments.ts`, `comments/dom.ts`, `comments/editors.ts`) + `/notifications` hub.

---

## 3. Unified Inventory System (`app/src/modules/inventory/`) — ✅ Phase 1 Implemented (Phases 2–4 Planned)

- **Storage Backend:** Unified SQLite core (`006_inventory_core.sql`, `007_inventory_units_and_defaults.sql`, `008_inventory_default_receive_qty.sql`) supporting `ingredient` (live) and future `prepared`, `consumable`, and `tool` domains + hierarchical `room › unit › shelf › bin` locations.
- **Phase 1 Shipped:** 4-bucket heuristic recipe ingredient extractor (`(...)` ignore filtering, malformed 1-click fixes, typo suggestions), Unmatched Review Inbox (**Ignore Always** + **Ignore via ()** + **Restore**), reusable `+stockAdjuster` widget (`[ + | − | = ]`), multi-line Pack & Unit Conversions (`bag, 50 lbs`, `case, 32`, `case, 6, 1 gal`), Default Receive (+) Amount with auto-learn & 1-tap pills, toggleable Bulk Update Mode (`/inventory?mode=bulk`) & Bulk Merge, sub-millisecond dotted-underline recipe highlighting with circle-slash out-of-stock icons, and 1-click scale-aware "Made This" production deduction with Undo.
- **Next Phases:** See [Inventory System Framework](inventory_system_framework.md) for Phases 2–4 (Produced Recipes, Non-Recipe Consumables, and Tools/Equipment with Locations).

---

## 4. Task Lists (`app/src/modules/tasks/`)

- **Storage Backend:** SQLite (`006_tasks.sql`):
  - `task_lists (id, name, scope_slug, description, created_by, created_at)`
  - `tasks (id, list_id, title, notes, status, due_date, assigned_user_id, created_by, completed_at, created_at)`
- **RBAC Scope:** `/tasks` and `/tasks/<scope_slug>`.
- **UI & Interactions:**
  - Instant completion checkbox toggle via `PATCH /api/tasks/:id/toggle` (`ApiClient`), due-date Mountain Time formatting, assignee filter, and overdue highlighting.

---

## 5. Calendar (`app/src/modules/calendar/`)

- **Storage Backend:** SQLite (`007_calendar.sql`):
  - `calendar_events (id, title, category, starts_at, ends_at, all_day, location, recipe_id, notes, created_by, created_at)`
- **RBAC Scope:** `/calendar`.
- **UI & Interactions:**
  - Monthly/agenda view rendered server-side in Mountain Time (`America/Denver`), optional link to a recipe (`recipe_id` for meal planning), and authenticated iCal (`.ics`) export endpoint (`GET /calendar/export.ics`).
