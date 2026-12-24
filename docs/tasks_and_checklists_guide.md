# Tasks, Recurring Checklists & Par-Driven Production Guide (`/tasks`)

## Overview

The `/tasks` module provides a mobile-first operational hub for kitchen and team workflows in `recipeNeo`, designed around five core principles:
1. **Assist, never block** — Par checks and schedules suggest actions while keeping 1-tap human overrides front and center.
2. **One tap, no typing** — Checkoffs, skips, par decisions, and claims are large thumb-friendly targets; typing is optional.
3. **Forgiving & reliable** — Idempotent set-state mutations with `version` checks (`409` on cross-user conflict), `sessionStorage` offline retry queue, background refresh on screen wake, and 5-second Undo toasts.
4. **Calm carryover** — Unfinished prep from yesterday prompts **Keep / Drop** instead of creating a growing wall of overdue alerts; Opening sees a shift handoff summary of last night's Closing.
5. **Closed production loop** — Completing a prep task or clicking **Made This** on a linked recipe deducts ingredients and offers to add the finished prepared item back into stock (`tx_type = 'produce'`).

## Data Model (`014_tasks_par_and_production.sql`, `015_inventory_tags_and_dynamic_filters.sql`, `016_inventory_location_sort_order.sql`)

- **`work_items`** — Unified table for checklist steps (`kind = 'step'`), par check rows (`kind = 'par_check'`), standalone tasks (`kind = 'task'`), and production items (`kind = 'prep'`). Standalone items have `run_id IS NULL`.
- **`checklist_templates` & `checklist_template_items`** — Reusable templates supporting `daily`, `weekly` (day-of-week), and `on_demand` (with `staff_can_start`) schedules, and two source modes: `manual` steps or `inventory_par` (multi-axis Dynamic Par Checklists filtering by Item Types, Location tree, `#tags` via `source_tags_json`, and Recipe Categories via `source_recipe_categories_json`, sorted in physical walk order via `inventory_locations.sort_order` with room dividers and cross-checklist `✓ Checked Xm ago` overlap badges).
- **`checklist_runs`** — Daily/on-demand instances snapshotted per kitchen business date (`America/Denver`, rolling over at `system_settings.tasks_day_rollover_hour`, default `4`am).
- **`inventory_par_levels` & `inventory_item_tags`** — Unified par model (`weekday IS NULL` default + `0..6` Sun–Sat overrides) replacing legacy `inventory_items.low_stock_threshold`, paired with `#tags` for station/purpose grouping.
- **`inventory_items.batch_yield_base_qty` / `batch_label`** — Explicit 1× batch yield on prepared items driving shortfall → half-batch prep suggestions and "Add to stock" defaults.
- **`inventory_transactions`** — Expanded with `produce` (in-house production) and `spot_count` (par-check shelf counts).
- **`work_reasons`** — Editable one-tap reason chips (`equipment_down`, `short_staffed`, `no_ingredients`, `not_needed`, `other`).

## RBAC Ladder (`/tasks` in `/admin/navigation`)

| Role | Permissions | Capabilities |
|---|---|---|
| **Reader** | `tasks:read` | View `/tasks` Today and `/tasks/history` (read-only). |
| **Writer** (Staff) | `tasks:read`, `tasks:work` | Check off/skip steps, run par checks (including spot counts), claim/complete tasks, quick-add open tasks, add today-only steps, start on-demand templates marked *Staff can start*. |
| **Editor** (Leads) | + `tasks:assign` | Assign tasks/steps to users or groups and start any on-demand checklist. |
| **Publisher** (Managers) | + `tasks:manage` | Create/edit/reorder checklist templates and reason chips; delete any task. |

## Key Routes & Files

- **Web Routes (`app/src/modules/tasks/routes.ts`):** `GET /tasks`, `GET /tasks/history`, `GET /tasks/templates`, `GET /tasks/templates/new`, `GET /tasks/templates/:id/edit`.
- **REST API (`app/src/modules/tasks/apiRoutes.ts`, documented in `/api/docs?doc=tasks`):** `/api/tasks/today`, `/api/tasks/badge`, `/api/tasks/history`, `/api/tasks/link-options`, `/api/tasks/items/*`, `/api/tasks/templates/*`, `/api/tasks/reasons/*`.
- **Client Bundles:** `app/src/client/tasks.ts`, `app/src/client/task-templates.ts`, `app/src/styles/tasks.css`.
- **Settings (`/admin/navigation#tasks-settings`):** `tasks_day_rollover_hour` (default `4`), `tasks_poll_seconds` (default `30`).
