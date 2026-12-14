# Expanded Content Types & Plone-Lite CMS Architecture Guide

> **Living Architectural Guide** — This document serves as the technical north star for evolving **recipeNeo** from a single-type Recipe application into a multi-content-type **Plone-Lite Content Management System** backed by a single unified Git repository at `/content`.

---

## 1. Core Architectural Pillars

The architecture decouples **four orthogonal concepts** that were previously coupled together:

1. **Content Types (`app/src/modules/<type>/`)** — Declarative schemas (`schema.json`), workflows (`workflow.md`), optional type-specific Pug views/editors, and optional domain hooks (such as `recipe`'s scaling renderer and Inventory integration).
2. **Content Folders & Root Sections (`/content/<section>/...`)** — Configured via a single unified Git-tracked `_folder.json` file everywhere. Top-level folders define Sections (nav visibility, path strategy, permissions root), while nested sub-folders optionally override local metadata and inherit `view`, `allowedTypes`, `defaultType`, and `sortBy` from their parent.
3. **Reusable View Registry (`ViewRegistry`)** — Named **Folder Views** (`cards`, `list`, `tree`, `journal`, `journal_full`, `default_item`) and **Item Views** (`document`, `slideshow`, `recipe`, `procedure`) that work across *any* content type by relying on a shared **Canonical Field Naming Contract**.
4. **Path-Scoped RBAC (Plone-Lite)** — Existing `content:read|create|edit|publish|delete` powers with prefix inheritance across `/recipes`, `/blog`, `/policies`, `/policies/food-safety`, etc., plus one new `content:manage` power for creating and configuring sections and folders.

```mermaid
flowchart TD
    GitRepo["Unified Git Repo: /content (.git)"]
    GitRepo --> SecRecipes["/content/recipes/\n_folder.json (cards, ['recipe'])"]
    GitRepo --> SecBlog["/content/blog/\n_folder.json (journal, ['blog-entry'])"]
    GitRepo --> SecPolicies["/content/policies/\n_folder.json (tree, ['page'])"]
    GitRepo --> SecOps["/content/operating/\n_folder.json (tree, ['procedure', 'page'])"]
    GitRepo --> SecMaint["/content/maintenance/\n_folder.json (tree, ['procedure', 'page'])"]

    subgraph CoreEngine["Generic Content Engine (app/src/content/)"]
        ViewReg["ViewRegistry\n(Folder & Item Views + ?view=)"]
        TypeReg["ContentTypeRegistry\n(schema.json + workflow.md + hooks)"]
        SecReg["SectionRegistry\n(discovers /content/**/_folder.json)"]
        BundleStore["Generic BundleStorage\n(arbitrary-depth bundles + Git mutex)"]
        ContentSvc["ContentService\n(RBAC, readonlyIf, baseRevision)"]
    end

    SecRecipes --> SecReg
    SecBlog --> SecReg
    SecPolicies --> SecReg
    SecOps --> SecReg
    SecMaint --> SecReg

    ViewReg --> ContentSvc
    TypeReg --> BundleStore
    SecReg --> BundleStore
    BundleStore --> ContentSvc

    ContentSvc --> WebRoutes["Generic Web & API Routers\n(/:section/... & /api/content/:section/...)"]
    ContentSvc --> Comments["Comments & Confirmations\n(auto-registered per section)"]
    ContentSvc --> Search["Global Search (Ctrl+K)\n(searches all readable sections)"]
```

---

## 2. Plone Classic / Barceloneta 3-Zone UI/UX Architecture

Every content page and folder enforces a strict **3-zone spatial separation** patterned after Plone Classic UI (Barceloneta), built on **Blades CSS**, semantic HTML (`<details>`, `<dialog>`, CSS Grid/Flexbox), and modular native ESM (adding tiny surgical headless libraries only when genuinely needed, such as Tiptap):

```
┌─────────────────────────────────────────────────────────────────────────┐
│ ZONE 1 — SITE-WIDE HEADER (layout.pug)                                  │
│ Brand │ Recipes  Blog  Policies  Operating  [Content ▾] │ Inv │ Conf    │
│       │ [Search Ctrl+K] │ 🔔 │ Tools ▾ │ Theme │ Profile │ Sign Out     │
├─────────────────────────────────────────────────────────────────────────┤
│ ZONE 2A — BREADCRUMBS (+breadcrumbs)                                    │
│ Home › Policies › Food Safety › Allergens                               │
├──────────────────────┬──────────────────────────────────────────────────┤
│ ZONE 2B — CONTEXTUAL │ ZONE 3 — EDITORIAL BAR (+editorialBar)           │
│ SIDEBAR              │ (Hidden for read-only users!)                    │
│ (+directoryTree /    │ [View] [Edit] [Contents] │ [+ Add New ▾]         │
│  archive sidebar)    │ [Display ▾] [State: Published ▾] [Actions ▾]     │
│                      ├──────────────────────────────────────────────────┤
│ ▸ Welcome            │ CONTENT / FOLDER BODY                            │
│ ▾ Food Safety        │                                                  │
│   • Allergens  ◀     │ # Allergen Handling Policy                       │
│   • Cold Storage     │ Effective: Jan 1, 2026 · Review: Jan 1, 2027     │
│ ▸ Sanitation         │ ...                                              │
│                      │ [+imageGallery] [+attachments] [+commentsSection]│
└──────────────────────┴──────────────────────────────────────────────────┘
```

### Reusable Shell Components (`app/src/templates/components/`)
- **`+breadcrumbs(trail)`**: Accessible `<nav aria-label="Breadcrumb">` showing Home → Section → nested Folders → Current Item.
- **`+editorialBar(ctx)`**: Contextual horizontal bar directly above the content/folder area, rendered **only** when the user has at least one editorial power (`content:create`, `content:edit`, `content:publish`, `content:delete`, or `content:manage`) on the current scope:
  - **Mode Tabs:** `View` | `Edit` (`content:edit`) | `Contents` (on folders, `content:manage` or `content:edit` — child table with accessible keyboard Up/Down + drag reordering, 1-click **Set as Default Page**, and status badges)
  - **`+ Add New ▾`:** Lists only the folder's `allowedTypes`, plus `+ New Folder` (`content:manage`)
  - **`Display ▾`:** Persists any allowed Folder View (`cards`, `list`, `tree`, `journal`, `journal_full`, or `default_item`) into `_folder.json` or any allowed Item View (`document`, `slideshow`, `recipe`, `procedure`) into item frontmatter (`view:`)
  - **`State ▾`:** Current workflow badge (`Draft` / `Published` / `Archived`) and permitted transitions
  - **`Actions ▾`:** `Folder Settings` (`content:manage`), `Permissions` (`admin:users` deep-link pre-scoped to this path), and `Delete` (`content:delete`)
- **`+directoryTree(tree, currentPath)`**: Collapsible left-hand folder tree for `tree` sections using native `<details>`/`<summary>`, highlighting the active node with `aria-current="page"` and collapsing cleanly on mobile.

### Top-Level Navigation & Workspace Hub (`/`)
- **Top Header:** Dynamic top-level Content Sections auto-filtered by read permission (overflowing into `Content ▾` if > 4), `Inventory`, `Confirmations`, `Search (Ctrl+K)`, Notification Bell, `Tools ▾` (`Stats`, `Audit`, `API Docs`, `Users`), Theme, Profile, Sign Out. Global `New Recipe` is removed in favor of contextual `+ Add New ▾`.
- **Workspace Hub (`/`):** Focused on (1) urgent Notifications & pending Confirmations, (2) Recent Blog posts, (3) readable Content Section cards with item counts, and (4) Recent Updates across all sections.

---

## 3. Unified Folder Configuration (`_folder.json`)

Every top-level section under `/content/` contains a `_folder.json`, and any nested sub-folder may optionally include a `_folder.json` to override local settings (otherwise inheriting `view`, `allowedTypes`, `defaultType`, and `sortBy` from its parent):

```json
{
  "title": "Policies & Standards",
  "description": "Official kitchen and operational policies requiring staff review.",
  "icon": "shield",
  "view": "tree",
  "pathStrategy": "nested",
  "allowedTypes": ["page"],
  "defaultType": "page",
  "defaultPage": "welcome",
  "sortBy": "title",
  "order": ["welcome", "food-safety", "allergens"],
  "navOrder": 30,
  "showInNav": true
}
```

- **Top-level-only fields:** `showInNav`, `navOrder`, `icon`, `pathStrategy` (`category` | `date` | `nested`).
- **Sort Order (`sortBy` + optional `order`):**
  - `sortBy`: `"title"` (A–Z, default for `tree`/`cards`), `"date_desc"` (newest first, default for `journal`), `"date_asc"`, or `"updated_desc"`.
  - `order`: optional array of child slugs pinned first in that exact sequence; any unlisted children (including items added directly via Git) sort underneath using `sortBy`.
- **Default Page (`defaultPage`):** Optional slug of a child page-bundle (e.g. `"welcome"` → `welcome/welcome.md`). When `view` is `"default_item"` (or `defaultPage` is selected via **Display ▾**), visiting the folder renders that page inside the folder shell (preserving sidebar & breadcrumbs).
- **URL Mapping & Reserved Slugs:** Clean top-level URLs (`/:section/...`) map 1:1 to `/content/:section/...`. `SectionRegistry` blocks reserved app routes (`api`, `admin`, `login`, `logout`, `profile`, `notifications`, `confirmations`, `inventory`, `stats`, `validate-all`, `export-all`, `static`, `images`, `avatars`, `feeds`, `health`, `search`).

---

## 4. Canonical Field Naming Contract & Built-In Content Types

To keep reusable views (`cards`, `list`, `tree`, `journal`, `journal_full`, `document`, `slideshow`), search, and notifications completely type-agnostic and aligned with **Dublin Core (`dcterms`)**, **all** content types follow one canonical field contract:

- **Canonical Fields:** `guid` (immutable UUIDv7 in YAML frontmatter, `dc:identifier`), `type` (explicit frontmatter type ID, `dc:type`), `title` (`# H1`, `dc:title`), `description` (plain-text YAML frontmatter blurb across all types including Recipes, `dc:description`), `created` (`YYYY-MM-DD` MT date, `dc:created`), `published_at` (`dc:issued`), `author` (`dc:creator`), `tags` (`string[]`, `dc:subject`), `status` (`Draft` | `Published` | `Archived`), optional `source` (`dc:source` on Recipes & Pages), `body` (main rich Markdown section), `images` (`images[0]` = cover photo), `attachments`, and `view` (optional frontmatter view override).
- **Single Source of Truth:** Declarative type metadata (`contentTypeId`, `label`, `pluralLabel`, `defaultView`, `allowedViews`, `editorTemplate`) lives inside each module's `schema.json` (validated by `app/schemas/content-definition.schema.json`) and is auto-discovered by `typeRegistry.ts`.

### Built-In Content Types (`app/src/modules/<type>/`)

| Content Type | Key Fields (`schema.json`) | Default & Allowed Item Views |
| --- | --- | --- |
| **`recipe`** | `title`, `category`, `summary`, `yields`, `prepTime`, `cookTime`, `tags`, `ingredients`, `instructions`, `notes`, `images`, `view` | Default: `recipe` · Allowed: `recipe`, `slideshow` (keeps scaling renderer & Inventory hooks) |
| **`blog-entry`** | `title`, `published_at` (`date`, required on Publish), `summary`, `tags`, `body` (`tiptap` rich), `images`, `view` | Default: `document` · Allowed: `document`, `slideshow` (auto-filed in `/blog/YYYY/MM/<slug>/`; moves if `published_at` changes while Draft) |
| **`page`** | `title`, `folder` (nested path), `summary`, `effective_date` (optional), `review_date` (optional), `tags`, `body` (`tiptap` rich), `images`, `view` | Default: `document` · Allowed: `document`, `slideshow` (Policies & Guides; pairs with Confirmations) |
| **`procedure`** | `title`, `folder` (nested path), `summary`, `equipment_or_area`, `frequency` (`As Needed`/`Daily`/`Weekly`/`Monthly`/`Quarterly`/`Annual`), `safety_notes` (`tiptap` callout), `tools_required`, `body` (labeled *"Steps & Instructions"*), `tags`, `images`, `view` | Default: `procedure` · Allowed: `procedure`, `document`, `slideshow` (Operating Instructions / SOPs & Maintenance) |

### Reusable View Registry (`app/src/content/viewRegistry.ts`)
- **Folder Views:** `cards`, `list`, `tree` (recursive outline showing all nested sub-content), `journal` (summary stream + Year/Month archive), `journal_full` (full inline bodies + Year/Month archive), `default_item` (renders `defaultPage`).
- **Item Views:** `document`, `slideshow` (photo-first carousel/lightbox + story), `recipe`, `procedure`.
- **View Switching:** Editors/managers persist views via **Display ▾**; readers can also preview any allowed view via `?view=<viewId>` (strictly validated against `allowedViews`).

---

## 5. Permissions & RBAC

- **Existing Plone-Lite Powers:** `content:read`, `content:create`, `content:edit`, `content:publish`, `content:delete` work out-of-the-box for any path scope (`/recipes`, `/blog`, `/policies`, `/policies/food-safety`, `/operating`, `/maintenance`) via prefix inheritance (`scopeMatchesPath`).
- **New Power (`content:manage`):** Added via SQLite migration (`009_content_manage_permission.sql`, granted to `Super User` by default) to govern creating/configuring top-level sections, creating/editing nested sub-folders (`_folder.json`), and reordering folder contents.
- **Moving Pages:** Changing a page's `folder` in the Edit form enforces `content:create` on the destination folder scope (`canMoveContentToCategory`).
- **Admin UI Scope Suggestions:** `/admin/users` dynamically suggests all discovered sections and nested folders from `SectionRegistry`.

---

## 6. Phased Implementation Roadmap

### Phase 1: Unified `/content` Git Repo & Generic Content Engine (Zero Regression)
1. Add `CONTENT_DIR` (`../content`) in `app/src/config.ts` with backward-compatible `RECIPES_DIR` fallback.
2. Migrate `/workspace/recipeNeo/recipes` → `/workspace/recipeNeo/content/recipes` using `git mv` inside a unified `/content` Git repo; add `/content/recipes/_folder.json`.
3. Build generic core modules in `app/src/content/`: `types.ts`, `viewRegistry.ts`, `typeRegistry.ts`, `sectionRegistry.ts`, and `bundleStorage.ts`.
4. Standardize `recipe` from `description` → `summary` (with legacy read fallback).
5. Generalize `markdownCommentStore` & `commentsApi.ts` for arbitrary-depth paths (`/api/comments/item?section=&id=`, keeping 2-segment routes backward compatible) and auto-register all discovered sections with `registerCommentableResolver()`.
6. Verify 100% of existing unit, integration, and Playwright E2E tests pass unchanged.

### Phase 2: New Content Types, Generic Routes, Barceloneta Shell & `content:manage` RBAC
1. Add `app/src/modules/blog/`, `app/src/modules/page/`, and `app/src/modules/procedure/` (`schema.json`, `workflow.md`, views) and seed `/content/{blog,policies,operating,maintenance}/_folder.json`.
2. Build generic web & API routers (`routes/web/contentRoutes.ts`, `routes/api/contentApi.ts`, `/images/:section/*`).
3. Build reusable Barceloneta Pug components (`+breadcrumbs`, `+editorialBar`, `+directoryTree`) and shared views (`content_browse_tree.pug`, `content_browse_list.pug`, `content_browse_journal.pug`, `content_folder_contents.pug`, `content_view_slideshow.pug`, `content_editor.pug`).
4. Update `layout.pug` (dynamic nav sections + `Tools ▾` dropdown) and evolve `index.pug` into the Workspace Hub.
5. Add `009_content_manage_permission.sql`, `content:manage` guard enforcement, and dynamic scope suggestions in `/admin/users`.

### Phase 3: Admin Section/Folder Manager UI, File Attachments & Unified Global Search
1. Build `/admin/sections` (`adminSections.ts` + `admin_sections.pug`, guarded by `content:manage`) for creating/configuring sections & folders visually.
2. Add co-located non-image file attachments (`attachmentService.ts`, strict allowlist `.pdf`, `.txt`, `.csv`, `.xlsx`, `.docx`, RBAC-checked `/files/:section/*` download route).
3. Extend Global `Ctrl+K` Search (`searchApi.ts` + `global-search.ts`) to index and search across all readable sections with type badges.
