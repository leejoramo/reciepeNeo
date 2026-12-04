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
     - `admin:stats` — View collection statistics
     - `admin:validate` — Run compliance audits
     - `admin:export` — Download ZIP exports
     - `admin:users` — Manage users, groups, roles, and scoped grants
     - `api:docs` — View API documentation

4. **Roles (`roles`, `role_permissions`)**
   - Named bundles of Powers seeded out of the box:

   | Role | Granted Powers | Typical Use |
   | --- | --- | --- |
   | **`Reader`** | `content:read` | Read-only access to published content in scope |
   | **`Writer`** | `content:read`, `content:create` | Author new drafts and edit own drafts (via dynamic `Owner`) |
   | **`Editor`** | `content:read`, `content:create`, `content:edit` | Edit any content item within scope |
   | **`Publisher`** | `Editor` + `content:publish`, `content:delete` | Publish, unpublish, archive, and delete content in scope |
   | **`Super User`** | All powers site-wide (`admin:*`, `api:docs`, `content:*`) | Full site administration |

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
- While `AUTH_ENABLED=false` (Phase 1 development), `src/guards/auth.ts` injects a synthetic `Super User` dev principal so all routes and workflow transitions work seamlessly until `/login` and `002_scoped_rbac.sql` are implemented.
