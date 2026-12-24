# Tasks & Checklists API

Mobile-first operational checklists, multi-axis Dynamic Par Checks (filtered by item types, storage location tree, `#tags`, and recipe categories), prep/restock work items, carryover resolution, and editable skip/override reasons scoped to `/tasks`.

## Endpoints

### Today, History & Work Items

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/tasks/badge` | `tasks:read` | Return `{ count }` of open/actionable items for the current user |
| `GET` | `/api/tasks/today` | `tasks:read` | Fetch today's checklist runs, dynamic par items, prep queue, carryover items, standalone tasks, and available on-demand templates |
| `GET` | `/api/tasks/history` | `tasks:read` | Fetch completed/skipped audit history (`?days=7`) |
| `GET` | `/api/tasks/link-options` | `tasks:read` | List linkable recipes, CMS documents, inventory items, and storage locations |
| `GET` | `/api/tasks/items/:id` | `tasks:read` | Fetch a single work item by ID |
| `POST` | `/api/tasks/items` | `tasks:work` | Create a standalone task, prep item, or today-only checklist step (assignment requires `tasks:assign`) |
| `PATCH` | `/api/tasks/items/:id` | `tasks:work` | Edit work item details (`title`, `notes`, `dueDate`, `priority`, `batches`, and assignees when `tasks:assign`) |
| `PUT` | `/api/tasks/items/:id/state` | `tasks:work` | Idempotent state transition (`open`, `done`, `skipped`, `good`, `prep_added`, `dismissed`) with optimistic `version` check (`409` on conflict), optional `spotCount`, `batches`, `producedQty`, and `reasonCode` |
| `PUT` | `/api/tasks/items/:id/claim` | `tasks:work` | Claim or unclaim a work item (`{ claimed: true \| false }`) |
| `POST` | `/api/tasks/items/:id/carryover` | `tasks:work` | Resolve yesterday's unfinished prep item (`{ decision: "keep" \| "drop" }`) |
| `DELETE` | `/api/tasks/items/:id` | `tasks:work` | Delete a work item (creator for own open standalone item, or `tasks:manage` for any item) |

### Checklist Templates & Reason Chips

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/tasks/templates` | `tasks:manage` | List all checklist templates and editable work reasons |
| `GET` | `/api/tasks/templates/:id` | `tasks:manage` | Fetch a checklist template and its steps |
| `POST` | `/api/tasks/templates` | `tasks:manage` | Create a `manual` or `inventory_par` checklist template (supports `bulkText` or structured `items`, plus multi-axis filters `sourceItemTypes`, `sourceLocationId`, `sourceTags`, `sourceRecipeCategories`) |
| `PATCH` | `/api/tasks/templates/:id` | `tasks:manage` | Update a checklist template and/or replace its steps |
| `DELETE` | `/api/tasks/templates/:id` | `tasks:manage` | Delete a checklist template |
| `POST` | `/api/tasks/templates/reorder` | `tasks:manage` | Reorder checklist templates (`{ orderedIds: [...] }`) |
| `POST` | `/api/tasks/templates/preview-dynamic` | `tasks:manage` | Preview matching inventory items and setup gaps (`missingParCount`, `missingYieldCount`, `missingCountUnitCount`) for a Dynamic Par filter |
| `POST` | `/api/tasks/templates/:id/start` | `tasks:work` | Start an on-demand checklist run (`tasks:work` if `staffCanStart`, otherwise requires `tasks:assign`) |
| `POST` | `/api/tasks/reasons` | `tasks:manage` | Create or update an editable skip/override reason chip (`code`, `label`, `appliesTo`, `sortOrder`, `isActive`) |
| `DELETE` | `/api/tasks/reasons/:code` | `tasks:manage` | Delete a custom reason chip |

## Authentication & CSRF

All state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require an authenticated session and a valid `x-csrf-token` header (or `_csrf` body field).
