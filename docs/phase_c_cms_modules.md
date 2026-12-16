# Phase C — Future CMS & Personal Hub Modules Plan

This document specifies the architecture, data models, RBAC scopes, and UI patterns for the 5 planned modules in **recipeNeo**.

### Shared Architectural Rules Across All Phase C Modules
- **Authorization:** Every module uses unified Plone-Lite `content:*` powers (`content:read|create|edit|publish|delete`) resolved through `ContentService` against logical `scopeFor(moduleId, ...)` paths.
- **Forms & Validation:** Every module declares a `schema.json` (and `workflow.md` where multi-stage publishing applies), rendering fields via `WIDGET_MANIFEST` + `renderSchemaFields()` and validating with shared jitless Zod (`schema-builder.ts`).
- **Frontend:** 100% **native ESM + `ApiClient`** (zero HTMX, zero inline `on*` handlers, strict nonce CSP).
- **Dates & Times:** All user-facing timestamps rendered in **Mountain Time (`America/Denver`)** via `src/utils/timeZone.ts`.
- **Accessibility:** Every module view must pass unconditional strict `@axe-core/playwright` WCAG 2.1 AA (including `color-contrast`) in `Neo`, `Neo Dark`, `Neo2`, and `Dark`.

---

## 1. Blog / Plain Content Pages & Procedures (`app/src/modules/{blog-entry,page,procedure}/`) — ✅ Implemented

- **Storage Backend:** Unified `/content` Git repository (`content/blog/YYYY/MM/<slug>/<slug>.md`, `content/policies/...`, `content/operating/...`, `content/maintenance/...`) powered by `BundleStorage`, `SectionRegistry` (`_folder.json`), auto-discovering `TypeRegistry` (`schema.json` single source of truth), `ViewRegistry`, and co-located PDF/doc attachments.
- **Dublin Core & Unified Validation:** Every content file persists immutable UUIDv7 `guid`, explicit `type`, `created`, YAML frontmatter `description`, and optional `source`, with unified server + client Zod v4 validation (`content_editor.pug` + `client-validation.js`).
- **Details:** See [Expanded Content Types & Plone-Lite CMS Architecture](expanded_content_types_architecture.md).

---

## 2. Comments & Notification Hub (`app/src/modules/comments/`, `app/src/modules/notifications/`) — ✅ Implemented

- **Storage Backend:** Git-backed sibling `comments.md` files (co-located inside each recipe page-bundle) paired with SQLite Notification Hub (`004_notifications_and_mentions.sql`) and user avatars (`005_user_avatars.sql`).
- **Features Shipped:** GitHub Discussions-inspired 2-level threading (top-level + flat 1-level replies), inline `{avatar} username` `@mention` pills with explicit acknowledgment (`needs_ack`), 4-emoji single-choice reactions (`👍`, `❤️`, `🎉`, `👀`), `Author` badge, `⋯` overflow menu (`Copy link`, `Edit`, `Delete` with cascade), 7-day inline `Resolve`/`Reopen`, reply collapsing (>4 replies), per-item mute backend, and private revocable Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`).
- **UI:** Modular Pug components (`+userAvatar`, `+commentCard`, `+commentsSection`) + split client ESM modules (`src/client/comments.ts`, `comments/dom.ts`, `comments/editors.ts`) + `/notifications` hub.

---

## 3. Unified Inventory System (`app/src/modules/inventory/`) — ✅ Implemented (Phases 1–2 + Locations & Tags)

- **Storage Backend:** Unified SQLite core (`006_inventory_core.sql` through `008`, plus `014_tasks_par_and_production.sql`, `015_inventory_tags_and_dynamic_filters.sql`, and `016_inventory_location_sort_order.sql`) supporting `ingredient`, `prepared`, `consumable`, and `tool` domains, unified `inventory_par_levels` (default + Sun–Sat overrides), `#tags`, and ordered hierarchical `room › unit › shelf › bin` storage locations.
- **Features Shipped:** 4-bucket heuristic recipe ingredient extractor (`(...)` ignore filtering, malformed 1-click fixes, typo suggestions), Unmatched Review Inbox (**Ignore Always** + **Ignore via ()** + **Restore**), reusable radio-mode `+stockAdjuster` widget (`[ + | − | = ]`), mode-specific item Settings (Purchased vs. Prepared vs. Tool), two-way Recipe ↔ Prepared Inventory linkage & "Made This" finished-goods stock logging, `Needs Setup` filter tab, `#tags` management, and `/inventory?tab=locations` Visual Tree + Markdown Outline Storage Location Manager with physical walk-order sorting.
- **Deferred Enhancements:** Separate Reorder Point & vendor ordering workflows, plus dedicated Consumables/Tools UX polish (see [Inventory System Framework](inventory_system_framework.md)).

---

## 4. Mobile-First Tasks & Checklists (`app/src/modules/tasks/`) — ✅ Implemented

- **Storage Backend:** SQLite migrations `014_tasks_par_and_production.sql` and `015_inventory_tags_and_dynamic_filters.sql` (`checklist_templates`, `checklist_template_items`, `checklist_runs`, `work_items`, `work_reasons`).
- **RBAC Scope:** `/tasks` (`tasks:read`, `tasks:work`, `tasks:assign`, `tasks:manage`).
- **Features Shipped:** Opening/Mid-Shift/Closing checklists, multi-axis Dynamic Inventory Par Checks (filtered by Item Types + Location tree + `#tags` + Recipe Categories, sorted in physical walk order with room dividers and live cross-checklist `✓ Checked Xm ago` overlap badges), always-visible inline stock counters, 1-tap `Good` / `+ Prep` / `+ Restock` actions using recipe `defaultScales`, business-day rollover (`America/Denver`, default 4am), History audit view, Homepage "My Tasks" strip, and mobile bottom navigation bar.
- **Deferred Enhancements:** Shared kitchen tablet mode ("Who did this?" quick-pick), Maintenance & Training checklist presets/photo proof, interval ("every N days") schedules, and live sync/refresh for already-spawned Dynamic Par runs.

---

## 5. Calendar (`app/src/modules/calendar/`) — Planned

- **Storage Backend:** SQLite (`017_calendar.sql`):
  - `calendar_events (id, title, category, starts_at, ends_at, all_day, location, recipe_id, notes, created_by, created_at)`
- **RBAC Scope:** `/calendar`.
- **UI & Interactions:**
  - Monthly/agenda view rendered server-side in Mountain Time (`America/Denver`), optional link to a recipe (`recipe_id` for meal planning), and authenticated iCal (`.ics`) export endpoint (`GET /calendar/export.ics`).
