# Inventory & Production API

SQLite-backed unified inventory for `ingredient`, `prepared`, `consumable`, and `tool` items, unified Par levels (default + Sun–Sat overrides), `#tags`, unit & pack conversions, hierarchical Storage Location Manager, Unmatched Review Inbox, and scale-aware 1-click "Made This" production deductions (with optional prepared-item output logging).

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/inventory/items` | `inventory:read` | List inventory items (`?type=ingredient\|prepared\|consumable\|tool`, `?stock=all\|low\|out`, `?q=`) |
| `POST` | `/api/inventory/items` | `inventory:write` | Create an inventory item (supports `itemType`, `parQty`/`parExpression`, `sourceRecipeId`, `batchYieldBaseQty`, `batchLabel`, `locationId`) and auto-link matching recipe lines |
| `GET` | `/api/inventory/items/:slug` | `inventory:read` | Fetch item details, aliases, tags, par levels, custom conversions, recent ledger, and referencing recipes |
| `PUT` | `/api/inventory/items/:slug` | `inventory:manage` | Update item metadata (`name`, `itemType`, `baseUnit`, `defaultReceiveQty`, `defaultReceiveUnit`, `defaultCountUnit`, `parQty`, `weekdayPars`, `sourceRecipeId`, `batchYieldBaseQty`, `batchLabel`, `tags`, `locationId`, `notes`, `isActive`) |
| `DELETE` | `/api/inventory/items/:slug` | `inventory:manage` | Delete item and reset linked recipe lines to `unmatched` |
| `POST` | `/api/inventory/items/:slug/adjust` | `inventory:write` | Fast stock adjustment (`mode: "add" \| "use" \| "set"`, `expression: "+2 bags"` or `qty`/`unit`; auto-learns `defaultReceiveQty`/`Unit` on first `+` receive if unset) |
| `POST` | `/api/inventory/bulk-adjust` | `inventory:write` | Atomically apply a batch of stock adjustments (`{ entries: [{ slug, mode, qty, unit }] }`) and return `transactionIds` for Undo |
| `POST` | `/api/inventory/items/:slug/aliases` | `inventory:write` | Link a synonym/alias (e.g. `Schmand`) and auto-link matching recipe lines |
| `DELETE` | `/api/inventory/aliases/:id` | `inventory:manage` | Remove an alias |
| `POST` | `/api/inventory/items/:slug/conversions` | `inventory:write` | Upsert a single pack/density conversion (`unitName`, `amountExpression` or `toBaseFactor`) |
| `PUT` | `/api/inventory/items/:slug/conversions` | `inventory:write` | Replace all pack conversions from multi-line text (`bag, 50 lbs`, `case, 32`, `case, 6, 1 gal`) |
| `DELETE` | `/api/inventory/conversions/:id` | `inventory:manage` | Remove a custom unit conversion |
| `GET` | `/api/inventory/locations` | `inventory:read` | List hierarchical storage locations (`room › unit › shelf › bin`) in walk order |
| `GET` | `/api/inventory/locations/tree` | `inventory:manage` | Fetch locations with item counts plus exported Markdown outline |
| `POST` | `/api/inventory/locations` | `inventory:manage` | Create a storage location |
| `PATCH` | `/api/inventory/locations/:id` | `inventory:manage` | Rename a storage location (rebuilds cached `full_path` for descendants) |
| `DELETE` | `/api/inventory/locations/:id` | `inventory:manage` | Delete a storage location (`?force=1` to unlink assigned items) |
| `POST` | `/api/inventory/locations/reorder` | `inventory:manage` | Persist explicit physical walk-order (`{ orderedIds: [...] }`) |
| `POST` | `/api/inventory/locations/markdown/preview` | `inventory:manage` | Preview diff for syncing storage locations from a Markdown bullet outline |
| `PUT` | `/api/inventory/locations/markdown` | `inventory:manage` | Apply Markdown outline location sync (`{ markdown, confirmUnlink }`) |
| `GET` | `/api/inventory/unmatched` | `inventory:read` | Fetch grouped unmatched & malformed ingredient lines plus `ignoredLines` |
| `POST` | `/api/inventory/unmatched/ignore` | `inventory:write` | Add a normalized phrase/line to `Ignore Always` (`inventory_ignored_lines`) |
| `POST` | `/api/inventory/unmatched/unignore` | `inventory:write` | Restore a line from `Ignore Always` and rescan published recipes |
| `POST` | `/api/inventory/unmatched/fix-recipe` | `content:edit` | Apply a 1-click spelling/formatting fix to a recipe `.md` file (with Git commit) |
| `POST` | `/api/inventory/rescan` | `inventory:write` | Rescan all Published recipes and refresh `recipe_ingredient_links` |
| `POST` | `/api/inventory/merge` | `inventory:manage` | Atomically merge one or more `sourceSlugs` into `targetSlug` (moves aliases, links, conversions, history, and compatible stock) |
| `POST` | `/api/inventory/undo` | `inventory:write` | Reverse one or more ledger transactions (`{ txIds: [...] }`) |
| `GET` | `/api/inventory/recipes/:category/:slug/preview` | `inventory:read` | Preview scale-aware deductions (`?scale=2`) and any linked `prepared` output item for the 1-click "Made This" dialog |
| `POST` | `/api/inventory/recipes/:category/:slug/produce` | `inventory:write` | Atomically deduct selected ingredients, optionally increment a linked `prepared` item (`produceOutput: { itemId, addBaseQty }`), and return `transactionIds` for Undo |

## Authentication & CSRF

All state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require an authenticated session and a valid `x-csrf-token` header (or `_csrf` body field).
