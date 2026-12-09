# Inventory & Production API

SQLite-backed inventory for recipe ingredients (with unified schema ready for prepared goods, consumables, and tools/locations), unit & pack conversions, Unmatched Review Inbox, and scale-aware 1-click "Made This" production deductions.

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/inventory/items` | `inventory:read` | List inventory items (`?type=ingredient`, `?stock=all\|low\|out`, `?q=`) |
| `POST` | `/api/inventory/items` | `inventory:write` | Create an inventory item and auto-link matching recipe lines |
| `GET` | `/api/inventory/items/:slug` | `inventory:read` | Fetch item details, aliases, custom conversions, recent ledger, and referencing recipes |
| `PUT` | `/api/inventory/items/:slug` | `inventory:manage` | Update item metadata (`name`, `baseUnit`, `defaultReceiveQty`, `defaultReceiveUnit`, `defaultCountUnit`, `lowStockThreshold`, `locationId`, `notes`) |
| `DELETE` | `/api/inventory/items/:slug` | `inventory:manage` | Delete item and reset linked recipe lines to `unmatched` |
| `POST` | `/api/inventory/items/:slug/adjust` | `inventory:write` | Fast stock adjustment (`mode: "add" \| "use" \| "set"`, `expression: "+2 bags"` or `qty`/`unit`; auto-learns `defaultReceiveQty`/`Unit` on first `+` receive if unset) |
| `POST` | `/api/inventory/bulk-adjust` | `inventory:write` | Atomically apply a batch of stock adjustments (`{ entries: [{ slug, mode, qty, unit }] }`) and return `transactionIds` for Undo |
| `POST` | `/api/inventory/items/:slug/aliases` | `inventory:write` | Link a synonym/alias (e.g. `Schmand`) and auto-link matching recipe lines |
| `DELETE` | `/api/inventory/aliases/:id` | `inventory:manage` | Remove an alias |
| `POST` | `/api/inventory/items/:slug/conversions` | `inventory:write` | Upsert a single pack/density conversion (`unitName`, `amountExpression` or `toBaseFactor`) |
| `PUT` | `/api/inventory/items/:slug/conversions` | `inventory:write` | Replace all pack conversions from multi-line text (`bag, 50 lbs`, `case, 32`, `case, 6, 1 gal`) |
| `DELETE` | `/api/inventory/conversions/:id` | `inventory:manage` | Remove a custom unit conversion |
| `GET` | `/api/inventory/locations` | `inventory:read` | List hierarchical storage locations (`room › unit › shelf › bin`) |
| `POST` | `/api/inventory/locations` | `inventory:manage` | Create a storage location |
| `GET` | `/api/inventory/unmatched` | `inventory:read` | Fetch grouped unmatched & malformed ingredient lines plus `ignoredLines` |
| `POST` | `/api/inventory/unmatched/ignore` | `inventory:write` | Add a normalized phrase/line to `Ignore Always` (`inventory_ignored_lines`) |
| `POST` | `/api/inventory/unmatched/unignore` | `inventory:write` | Restore a line from `Ignore Always` and rescan published recipes |
| `POST` | `/api/inventory/unmatched/fix-recipe` | `content:edit` | Apply a 1-click spelling/formatting fix to a recipe `.md` file (with Git commit) |
| `POST` | `/api/inventory/rescan` | `inventory:write` | Rescan all Published recipes and refresh `recipe_ingredient_links` |
| `POST` | `/api/inventory/merge` | `inventory:manage` | Atomically merge one or more `sourceSlugs` into `targetSlug` (moves aliases, links, conversions, history, and compatible stock) |
| `POST` | `/api/inventory/undo` | `inventory:write` | Reverse one or more ledger transactions (`{ txIds: [...] }`) |
| `GET` | `/api/inventory/recipes/:category/:slug/preview` | `inventory:read` | Preview scale-aware deductions (`?scale=2`) for the 1-click "Made This" dialog |
| `POST` | `/api/inventory/recipes/:category/:slug/produce` | `inventory:write` | Atomically deduct selected ingredients and return `transactionIds` for Undo |

## Authentication & CSRF

All state-changing requests (`POST`, `PUT`, `DELETE`) require an authenticated session and a valid `x-csrf-token` header (or `_csrf` body field).
