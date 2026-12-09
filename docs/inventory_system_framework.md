# Inventory System Framework & Architecture Plan

> **Status:** Living Framework — **Phase 1 (Recipe Ingredients) Implemented** (`006`–`008` migrations, `+stockAdjuster`, multi-line Pack Conversions, Bulk Update Mode, Default Receive Amount + auto-learn, Bulk Merge, recipe highlights + out-of-stock circle-slash icon, and 1-click "Made This"); **Phases 2–4 Planned**
> **Scope:** Unified inventory architecture starting with **Phase 1: Recipe Ingredients**, designed to expand cleanly into **Produced Recipes**, **Consumables**, and **Tools & Resources with Locations**.

---

## 1. Vision & Guiding Principles

Kitchen and bakery inventory systems fail when they demand too much data entry or force cooks to fight rigid rules. This framework is built around five non-negotiable principles:

1. **Super Simple, 1-Click Fast Paths:** Common actions (logging that you made a recipe, receiving 2 bags of flour, updating a count) take **one click or one short input**. Adding details (conversions, par levels, locations, notes) is always optional and never blocks daily use.
2. **Graceful Degradation Over Blocking:** If a recipe says `*1pinch* salt`, `additional white sugar`, or `*1 cup* flour` when flour is tracked in `kg` without a cup-to-gram conversion yet, the system shows it as an *unestimated note* rather than throwing errors or refusing to log production.
3. **Non-Destructive Recipes + Easy Source Cleanup:** Recipes remain clean, portable RecipeMD Markdown files. Inventory links live in SQLite—not cluttered syntax inside `.md` files. At the same time, the review workflow provides a **1-click "Fix spelling/wording in recipe"** pathway (with normal Git commit history) so typos like `blueberrys` → `blueberries` are cleaned up at the source.
4. **One Unified Core, Phased Rollout:** A single SQLite model (`inventory_items` + `inventory_locations` + `inventory_transactions`) supports all four future domains (`ingredient`, `prepared`, `consumable`, `tool`) without schema rewrites, while Phase 1 ships a focused, uncluttered UI exclusively for **Ingredients**.
5. **recipeNeo-Native Architecture:** Built on `bun:sqlite` numbered migrations, ElysiaJS + PugJS + Blades CSS, strict nonce-based CSP, Mountain Time (`America/Denver`) timestamps, scoped RBAC, and WCAG 2.1 AA accessibility.

---

## 2. Phased Expansion Roadmap

| Phase | Domain (`item_type`) | Primary Capabilities |
| :--- | :--- | :--- |
| **Phase 1 (Start Here)** | `ingredient` | Extract & normalize ingredients from recipes, Unmatched Review Inbox (alias / fix recipe / create / ignore), flexible units & pack conversions, subtle recipe highlighting + hover/click stock popover, 1-click "Made This" estimated usage deduction, fast `/inventory` add/count/receive UI |
| **Phase 2** | `prepared` | Track inventory of **produced recipes** (e.g., 12 Crème Brûlée ramekins, 2 batches of Butterscotch Sauce) — logging a recipe run both deducts ingredients *and* optionally increments prepared stock, with shelf-life / batch date notes |
| **Phase 3** | `consumable` | Track non-recipe consumables (paper cups, parchment sheets, pastry boxes, labels) with pack sizes, low-stock par alerts via the existing Notification Hub, and quick-receive / reorder lists |
| **Phase 4** | `tool` | Track tools, pans, appliances, and shared resources with **hierarchical location tracking** (`room` → `unit` [shelving unit / fridge] → `shelf` [shelf / drawer] → `bin`), check-out/transfer history, and maintenance notes |


---

## 3. Unified Data Model (`bun:sqlite`)

All inventory state lives in SQLite (`app/src/database/migrations/006_inventory_core.sql`) for fast indexed lookups, atomic stock transactions, and zero Git commit noise on everyday counts and deductions.

```mermaid
erDiagram
    inventory_locations {
        int id PK
        text name
        text location_type "room | unit | shelf | bin"
        int parent_id FK
        text full_path "e.g. Kitchen > Fridge 1 > Shelf 2 > Bin A"
        text notes
    }

    inventory_items {
        int id PK
        text slug UK
        text name
        text item_type "ingredient | prepared | consumable | tool"
        text base_unit "g | ml | each"
        real current_qty
        real low_stock_threshold
        int location_id FK
        text source_recipe_id "optional, Phase 2 prepared"
        text notes
        int is_active
        text updated_at
    }

    inventory_aliases {
        int id PK
        int item_id FK
        text alias_normalized UK
        text alias_display
    }

    inventory_unit_conversions {
        int id PK
        int item_id FK
        text unit_name "bag | case | cup | carton"
        real to_base_factor "multiplier into base_unit"
        text notes
    }

    inventory_transactions {
        int id PK
        int item_id FK
        text tx_type "receive | use | recipe_run | adjust | count | transfer"
        real delta_base_qty
        real resulting_qty
        text input_display "e.g. +2 bags or -400g"
        text ref_type "optional: recipe"
        text ref_id "optional: dessert/creme-brulee"
        real ref_scale "optional: 2.0"
        int actor_user_id FK
        text note
        text created_at
    }

    recipe_ingredient_links {
        int id PK
        text recipe_id "category/slug"
        int line_index
        text raw_line
        text parsed_name
        real amount_factor
        text amount_unit
        int item_id FK "nullable until matched"
        text status "matched | unmatched | ignored"
        text alt_group "non-null for A or B alternatives"
        int is_default "1 for default option in alt_group (first option if unspecified)"
        int is_optional "1 for add-ons/extras like +4tbsp if needed (default: NONE)"
    }

    inventory_locations ||--o{ inventory_items : "stores"
    inventory_items ||--o{ inventory_aliases : "known as"
    inventory_items ||--o{ inventory_unit_conversions : "measured in"
    inventory_items ||--o{ inventory_transactions : "ledger"
    inventory_items ||--o{ recipe_ingredient_links : "referenced by"
```

### Key Schema Design Notes
- **Cached Balance + Immutable Ledger:** `inventory_items.current_qty` gives O(1) reads for recipe highlighting and dashboards, while every change writes a row to `inventory_transactions` inside a SQLite transaction—enabling instant **Undo** on 1-click actions and a full audit trail.
- **Zero-Cost Future Columns:** `item_type`, `location_id`, and `source_recipe_id` exist from Day 1 with sensible defaults (`item_type = 'ingredient'`, `location_id = NULL`), so Phases 2–4 plug in cleanly without destructive migrations.
- **Normalized Aliases:** `inventory_aliases` maps synonyms, regional names, and alternate spellings (e.g., `schmand` → `soured cream`, `all purpose flour` → `flour`) to a single canonical item.
- **Hierarchical Locations:** `inventory_locations` models nested storage paths (`room` → `unit` [shelving unit/fridge] → `shelf` [shelf/drawer] → `bin`) via `parent_id` and caches `full_path` (e.g., `Main Kitchen › Walk-in Fridge › Shelf 1 › Dairy Bin`) for instant display without recursive queries on every view.

---

## 4. Ingredient Extraction, Normalization & Cleanup Pipeline

Real recipes in `recipes/` show the exact edge cases the parser must handle gracefully:

| Real Recipe Line | What the Parser Extracts | How Inventory Handles It |
| :--- | :--- | :--- |
| `- *350g* blueberrys` | `350`, `g`, `"blueberrys"` | Flagged in **Unmatched Inbox** with 1-click **"Fix spelling in recipe"** → `blueberries` (or link as alias) |
| `- *200g* soured cream (Schmand)` | `200`, `g`, `"soured cream"`, note: `"Schmand"` | Matches `soured cream`; parenthetical `(Schmand)` stripped during matching and optionally saved as an alias |
| `- *200ml* milk (+*4tbsp* if needed)` | Primary: `200 ml milk`; Optional extra: `4 tbsp milk` | Primary is included in default 1-click deduction; optional `+4tbsp` appears as an unchecked toggle in preview |
| `- *2 large* eggs` & `- *1* egg` | `2`, `each` (size: `large`), `"egg"` | Singularized + size/prep modifiers (`large`, `soft`, `melted`, `chopped`) stripped so both map to canonical `egg` |
| `- *4* egg yolks` | `4`, `each`, `"egg yolk"` | Distinct from whole `egg` by default, or user can link `egg yolk` → `egg` (1:1) if they track whole eggs |
| `- *100g* soft butter` & `- *25g* butter` | `100 g butter`, `25 g butter` | Prep adjective `soft` stripped automatically → both match `butter` |
| `- +*1tsp* baking soda` | `1`, `tsp`, `"baking soda"` | Leading `+` trimmed cleanly before amount parsing |
| `- oil or butter for the pan` | Alternative group: `[oil, butter]`, amount: `null`, note: `"for the pan"` | Split on ` or `; both highlighted on recipe; in "Made This" preview, defaults to the explicit default or **first option** (`oil`), with 1-click switch or skip |
| `- Or you can use the jam of your choice!` | Prose / serving suggestion | Ignored automatically if written as a plain/`> ` note or `_italicized_` bullet; otherwise flagged in Unmatched Inbox with **"Ignore / Convert to note"** pre-selected |

### Default Selection & 4-Bucket Heuristic Classifier
- **Quantity & Alternative Options:** When a line offers alternatives or quantity options (e.g., `oil or butter`, `100g butter or 80ml oil`), one option is marked `is_default = 1`. If no explicit default is provided, **the first option is used by default**.
- **Add-Ons & Optional Extras:** Suggested add-ons (e.g., `(+*4tbsp* if needed)`, `(optional)`, `if needed`, `additional white sugar`) always default to **NONE** (unchecked in the "Made This" preview unless the cook opts in).
- **Natural Markdown Ignore & Heuristic Classification (No HTML Comments Needed):**
  1. **Auto-Ignore (Silent):** Non-bullet lines (`> ...` blockquotes or plain paragraphs) inside `## Ingredients`, **any words or full lines wrapped in parentheses `(...)`** (e.g., `(Schmand)`, `(+*4tbsp* if needed)`, or `- (Or you can use the jam of your choice!)`), and non-`Published` recipes by default. Global ignores (starting with `'water'` seeded transparently) live in `inventory_ignored_lines` (**Ignore Always**) and are 1-click restorable.
  2. **Auto-Classify & Normalize:** Strip benign syntax noise (leading `+`), strip parenthetical notes & prep/size adjectives (`large`, `soft`, `fresh ground`, `chopped`), singularize (`eggs` → `egg`), split `A or B` alternatives, detect optional/add-on markers, and keep unmeasured staples (`salt`, `pepper`, `oil`) highlighted as unestimated notes.
  3. **Malformed / Suggest 1-Click Fix in Recipe:** Flag bullet-wrapped sub-headings (`- ## Cake:` → `### Cake`), numbered prefixes inside bullets (`- 1. *1 cup* Rice` → `- *1 cup* Rice`), and close spelling/unit typos (edit distance ≤ 2, e.g., `blueberrys` → `blueberries`, `tbls` → `tbsp`) for 1-click recipe cleanup with Git commit.
  4. **Unmatched Inbox (Smart Pre-Selected Action):** Lines matching prose/serving-suggestion signals (starts with `Or `, contains `of choice` / `you can use`, ends with `!`, or > 6 words with no amount) pre-select **"Ignore / Convert to note"**; all other unmatched lines pre-select **"Create Ingredient"** or **"Link as Alias"**.

### Normalization Pipeline Flow

```mermaid
flowchart LR
    A["Recipe .md Line"] --> B["Strip leading + & extract amount/unit"]
    B --> C["Extract parenthetical notes & optional extras"]
    C --> D["Split 'A or B' alternatives"]
    D --> E["Strip prep/size adjectives & singularize"]
    E --> F{"Match canonical name or alias?"}
    F -- "Yes" --> G["Link to inventory_item (highlighted on recipe)"]
    F -- "No" --> H["Unmatched Review Inbox"]
    H --> I1["1-Click: Link as Alias"]
    H --> I2["1-Click: Fix Spelling in Recipe (Git commit)"]
    H --> I3["1-Click: Create New Ingredient"]
    H --> I4["1-Click: Ignore Prose Line"]
```

### Syncing Recipe Changes
- Whenever a recipe is created, edited, or deleted (or via a manual **"Rescan Recipes"** button / `rs_tools` CLI), `syncRecipeIngredients(recipeId)` refreshes `recipe_ingredient_links` for that recipe in milliseconds.
- Previously ignored prose lines (matched by normalized text) stay ignored automatically across edits.

---

## 5. Units, Pack Sizes & Graceful Conversion Engine

To keep unit math effortless without ever forcing tedious setup:

1. **One Base Stock Unit per Item:** Every inventory item picks one simple base unit when created:
   - **Weight:** `g` (displayed nicely as `kg` when ≥ 1,000 g, e.g., `2.4 kg`)
   - **Volume:** `ml` (displayed nicely as `L` when ≥ 1,000 ml, e.g., `1.5 L`)
   - **Count:** `each` (e.g., `18 eggs`, `4 vanilla beans`)
2. **Automatic Same-Family Conversions (Zero Setup):**
   - **Mass family:** `mg`, `g`, `kg`, `oz`, `lb` convert automatically to `g`.
   - **Volume family:** `ml`, `cl`, `dl`, `L`, `tsp`, `tbsp`, `fl oz`, `cup`, `pt`, `qt`, `gal` convert automatically to `ml`.
   - **Count family:** `each` / unitless (`*4* egg yolks`), `dozen` (`× 12`) convert automatically to `each`.
3. **Optional Per-Item Pack & Cross-Family Conversions:**
   - **Purchase/Storage Packs:** Define how you buy or count it, e.g., `1 bag = 2 kg`, `1 case = 12 bags` (or `24 kg`), `1 carton = 12 each`. When adding or counting stock, typing `+2 bags` or `+1 case` automatically converts to base stock!
   - **Cross-Family Density (Optional):** Only when needed (e.g., a recipe uses `1 cup` of flour while you stock flour in `kg`), add a single rule on the item (`1 cup = 120 g`, or pick from a small built-in kitchen preset list for common staples like flour, sugar, butter, milk, water).
4. **Non-Blocking Fallback:**
   - Vague amounts (`1 pinch`, `to taste`, `additional white sugar`) or missing cross-family conversions never error out—they appear in the "Made This" preview as *"Not estimated (add conversion?)"* with an optional 1-click link to add the conversion later.

---

## 6. User Experience & 1-Click Fast Paths

### A. Subtle Highlighting on Recipe Pages
- Known inventory ingredients inside `## Ingredients` render with a **subtle dotted underline** (`border-bottom: 1px dotted`)—no heavy pills or visual clutter when stock is healthy.
- If an item is **low stock** (below `low_stock_threshold`) or **out of stock** (`<= 0`), a small subtle status dot/tint indicates attention is needed.
- **Hover / Focus:** Native accessible tooltip / popover shows `Butter · 1.2 kg on hand` (or `Out of stock`).
- **Click:** Opens a lightweight inline popover with:
  - Current stock & location (when set)
  - Quick **+Add / -Use / Set** mini-input (for users with `inventory:write`)
  - Link to full item history on `/inventory/:slug`

### B. 1-Click "Made This" (Log Production & Estimate Usage)
- Placed cleanly in the recipe header/action bar (respecting the user's currently selected scale, e.g. `1×`, `2×`, `8×`).
- Clicking **"Made This"** opens a compact native `<dialog>` preview:
  - Header: `Log Production — Blueberry Pancakes (2×)` (with quick scale switcher if needed)
  - Pre-checked list of all matched, convertible ingredients with their calculated deduction and projected remaining stock (e.g. `Blueberries: -700 g (1.8 kg → 1.1 kg)`)
  - Add-ons / optional extras (e.g. `+4 tbsp milk if needed`) default to **NONE** (unchecked unless opted in)
  - Alternatives / quantity options (e.g. `oil or butter`) default to the configured default—or the **first option** if none is specified—with 1-click switch or skip
  - Unestimated items (e.g. `1 pinch salt`) listed cleanly at the bottom as informational notes
  - Primary CTA: **1-Click "Deduct & Log"** — commits atomically and shows a toast/banner with an instant **Undo** button.

### C. Streamlined `/inventory` Dashboard
- **Top Bar:** Instant filter search (`Ctrl+K` global command palette will also index inventory items!), quick filter chips (`All`, `Low Stock`, `Out of Stock`, `Unmatched in Recipes (N)`), and **+ Add Ingredient** button.
- **Fast Stock Table:** Each row shows Item Name, Current Stock (human-formatted, e.g., `2.4 kg`), Status badge, Recipe Count (how many recipes use it), and inline quick actions:
  - **Quick Adjust input/buttons:** `+` / `−` / `Set` accepting simple unit expressions like `500g`, `2 bags`, `1.5 kg`, or `12`.
- **Unmatched Ingredients Tab:** One clean queue showing every unrecognized recipe ingredient line across the collection, grouped by normalized name with recipe links and 1-click **Link as Alias**, **Fix in Recipe**, **Create Ingredient**, or **Ignore**.

---

## 7. Security, RBAC & Integration

- **Scoped RBAC Permissions:**
  - `inventory:read` — View `/inventory`, see recipe highlights & stock tooltips (granted to `Reader` and above by default, configurable in `/admin/users`)
  - `inventory:write` — Log recipe usage ("Made This"), add/receive stock, update counts (granted to `Author` / `Editor` and above)
  - `inventory:manage` — Create/edit/archive/merge items, define conversions & locations, bulk-fix recipe spellings (granted to `Publisher` / `Super User`)
- **CSRF & CSP:** All state-changing `/api/inventory/*` routes enforce `x-csrf-token`; all client UI uses modular TypeScript bundles under `app/src/client/` with zero inline `on*` handlers.
- **Timezones:** All ledger timestamps stored and displayed in Mountain Time (`America/Denver`) using `formatMountainTimestamp()` / `formatRelativeMountainTime()`.
- **API Docs:** All `/api/inventory/*` endpoints will be documented in `app/src/routes/api/docs/inventory.md` and registered on `/api/docs`.

---

## 8. Performance & Latency Architecture

Keeping recipe viewing and `/inventory` instantaneous is a first-class design requirement:

| Operation | Strategy | Expected Cost |
| :--- | :--- | :--- |
| **Recipe page view (`GET /recipes/:cat/:slug`)** | Zero Markdown re-parsing or fuzzy matching. One single indexed SQLite `JOIN` on `recipe_ingredient_links(recipe_id, status)` + `inventory_items` returns all matched ingredients and cached `current_qty`. | **~0.05–0.15 ms** DB + **~0.1–0.2 ms** single-pass HTML decoration |
| **Recipe page client payload** | No extra API calls on page load. Highlighted ingredients carry lightweight `data-*` attributes (`data-inv-slug`, `data-inv-qty`, `data-inv-status`); detailed conversions/history load lazily only on click. | **~1–2 KB** HTML overhead, **0** extra HTTP requests |
| **Recipes index (`/recipes`)** | Does not query inventory tables at all. | **0 ms** overhead |
| **Recipe save / edit** | `syncRecipeIngredients(recipeId)` parses only the single modified recipe and upserts its links inside one transaction. | **< 2 ms** per save |
| **Full-collection rescan** | Batch transaction across all recipes; even 2,000 recipes (~30,000 lines) completes in **< 1 second**. | On-demand / CLI only |

Required SQLite indexes from Day 1:
- `idx_ril_recipe ON recipe_ingredient_links(recipe_id, status)` (O(log N) recipe highlight query)
- `idx_ril_item ON recipe_ingredient_links(item_id)` (fast "used in N recipes" lookup on `/inventory`)
- `idx_aliases_norm ON inventory_aliases(alias_normalized)` (O(1) unique index for matching)
- `idx_tx_item_created ON inventory_transactions(item_id, created_at DESC)` (fast per-item history)

---

## 9. Proposed Implementation Breakdown (Future Phases)

When we are ready to begin building **Phase 1 (Recipe Ingredients)**, the work breaks cleanly into four small, testable milestones:

1. **Milestone 1A — Database, Units Engine & Ingredient Extractor**
   - Migration `006_inventory_core.sql`
   - Pure TypeScript unit conversion engine (`app/src/modules/inventory/units.ts`) + unit tests
   - Ingredient line normalizer & recipe scanner (`app/src/modules/inventory/extractor.ts`) + unit tests covering real repo recipes
2. **Milestone 1B — Inventory Service & REST API**
   - Service layer (`app/src/modules/inventory/inventoryService.ts`) for CRUD, atomic stock ledger, undo, alias linking, and safe recipe spelling fix (with Git commit)
   - REST API (`app/src/routes/api/inventoryApi.ts`) + `/api/docs` entry + integration tests
3. **Milestone 1C — `/inventory` UI & Unmatched Review Inbox**
   - `/inventory` dashboard, quick add/adjust controls, item detail/conversion editor, and Unmatched Ingredients review inbox
   - Global `Ctrl+K` search integration
4. **Milestone 1D — Recipe Highlighting & 1-Click "Made This" Flow**
   - Subtle dotted underline + hover tooltip + click popover on recipe pages
   - 1-click "Made This" scale-aware deduction dialog with Undo
   - Playwright E2E + strict WCAG 2.1 AA (`axe-core`) tests across all themes

---

## 10. Open Flex Points (To Revisit As We Go)

> [!NOTE]
> These design knobs are intentionally left flexible so we can adjust them as real kitchen usage informs us:
> 1. **Negative Stock Behavior:** Should deductions clamp at `0` or allow negative numbers (e.g. `-200 g`) to signal that stock counts are behind? *(Default leaning: allow negative with a gentle warning, or clamp at `0`—easy 1-line setting.)*
> 2. **Low-Stock Notifications:** Should crossing below `low_stock_threshold` emit a notification into the existing Notification Hub (`/notifications` + Atom feed)? *(Great Phase 1.5 / Phase 3 enhancement.)*
> 3. **Built-In Kitchen Density Presets:** Should we ship a small starter lookup table (~25 baking staples like flour, sugar, butter, milk, cream, cocoa) for optional 1-click cup↔gram setup?
> 4. **Recipe Authoring Autocomplete:** Later, we can add ingredient autocomplete inside the recipe editor so new recipes naturally use standardized ingredient names from the start.
