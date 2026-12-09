# recipeNeo Permissions & Authorization Architecture ("Plone-Lite")

## Overview

**recipeNeo** uses a lightweight, Plone-inspired **Scoped Role-Based Access Control (RBAC)** architecture designed to scale cleanly from Recipes to future CMS modules (Blog/Pages, Comments, Inventory, Task Lists, Calendar) without multiplying permission keys per module.

---

## Core Concepts

1. **Users (`users`)**
   - Authenticated accounts (`id`, `username`, `email`, `display_name`, `password_hash`, `is_active`).
   - Authentication is handled via Argon2id (`Bun.password`) + HTTP-only SQLite sessions (`sessions` table).

2. **Groups (`groups`, `user_groups`)**
   - Logical departments, households, or sections (e.g., `Family`, `Kitchen`, `Bloggers`, `Administrators`).
   - Users inherit all role grants assigned to any group they belong to.

3. **Powers / Permissions (`permissions`)**
   - Small, generic set of atomic capabilities—**not** duplicated per module:
     - `content:read` — View and search content
     - `content:create` — Create new drafts/items
     - `content:edit` — Edit any item within scope
     - `content:publish` — Publish, unpublish, or archive items
     - `content:delete` — Permanently delete items
     - `inventory:read` — View `/inventory`, recipe ingredient highlights, and stock tooltips
     - `inventory:write` — Log recipe usage ("Made This"), receive/adjust stock, bulk update, and manage aliases/conversions
     - `inventory:manage` — Edit/delete/merge inventory items, configure default receive/count units, and manage storage locations
     - `admin:stats` — View collection statistics
     - `admin:validate` — Run compliance audits
     - `admin:export` — Download ZIP exports
     - `admin:users` — Manage users, groups, roles, and scoped grants
     - `api:docs` — View API documentation

4. **Roles (`roles`, `role_permissions`)**
   - Named bundles of Powers seeded out of the box:

   | Role | Granted Powers | Typical Use |
   | --- | --- | --- |
   | **`Reader`** | `content:read`, `inventory:read` | Read-only access to published content & inventory levels in scope |
   | **`Writer`** | `Reader` + `content:create`, `inventory:write` | Author new drafts (edit own via `Owner`), log production & update stock |
   | **`Editor`** | `Writer` + `content:edit` | Edit any content item within scope & update inventory stock |
   | **`Publisher`** | `Editor` + `content:publish`, `content:delete`, `inventory:manage` | Publish, unpublish, archive, delete content, and manage/merge inventory items |
   | **`Super User`** | All powers site-wide (`admin:*`, `api:docs`, `content:*`, `inventory:*`) | Full site administration |

5. **Dynamic `Owner` Role**
   - Not stored in `role_grants`—computed at request time when `record.author === user.username` (from Markdown frontmatter `author:` or SQLite `created_by`).
   - Enables a `Writer` to edit or submit their own `Draft` without granting edit rights over other authors' drafts.

6. **Scoped Route Grants (`role_grants`) — Plone Acquisition**
   - Every role assignment to a User or Group carries a `scope_path` (defaulting to `'/'` for site-wide):

   ```sql
   CREATE TABLE IF NOT EXISTS role_grants (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'group')),
     principal_id INTEGER NOT NULL,
     role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
     scope_path TEXT NOT NULL DEFAULT '/',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (principal_type, principal_id, role_id, scope_path)
   );
   CREATE INDEX IF NOT EXISTS idx_role_grants_scope ON role_grants (scope_path);
   ```

   - **Prefix Inheritance:** When resolving effective roles for a request path (after stripping any optional `APP_PREFIX` like `/recipeNeo`), the resolver collects all grants whose `scope_path` is a path-boundary prefix of the target URL:
     - Request: `/recipes/breakfast/blueberry-pancakes`
     - Inherited scopes: `'/'`, `'/recipes'`, `'/recipes/breakfast'`, `'/recipes/breakfast/blueberry-pancakes'`
   - **Examples:**
     - Grant group `Family` the role `Reader` on `'/'` → can read all published sections.
     - Grant group `Kitchen` the role `Editor` on `'/recipes'` → can edit any recipe, but not `/blog`.
     - Grant user `lee` the role `Super User` on `'/'` → full access everywhere.

---

## Integration with `workflow.md` & `schema.json`

- **`workflow.md`** lists **Role names** (including `Owner`) in its `Roles` column:
  ```markdown
  | Current State | Action | Roles | Next State |
  | :--- | :--- | :--- | :--- |
  | Draft | Save Draft [outline] | Owner, Editor, Publisher, Super User | Draft |
  | Draft | Publish [primary] | Publisher, Super User | Published |
  | Published | Save Changes [primary] | Editor, Publisher, Super User | Published |
  | Published | Unpublish to Draft [outline] | Publisher, Super User | Draft |
  | Published | Archive [secondary] | Publisher, Super User | Archived |
  | Archived | Restore to Draft [outline] | Publisher, Super User | Draft |
  ```
- **`schema.json`** uses the same Role names in `visibleIf`, `readonlyIf`, and `requiredIf` (with `"*"` matching any role).
- When `AUTH_ENABLED=false` (local dev passthrough), `src/guards/auth.ts` injects a synthetic `Super User` principal. When `AUTH_ENABLED=true`, users authenticate via `/login` (Argon2id + HTTP-only SQLite `sessions`), manage display names & 160×160 JPEG avatars at `/profile`, and administrators manage users, groups, and scoped grants at `/admin/users`.
