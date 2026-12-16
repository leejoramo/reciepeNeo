/**
 * @file Shared TypeScript types for the unified Inventory System.
 */

/** Supported inventory domain types (Phase 1 ships `ingredient`; Phases 2–4 reuse the same table). */
export type InventoryItemType = 'ingredient' | 'prepared' | 'consumable' | 'tool'

/** Base stock unit used for storing `current_qty` on an inventory item. */
export type BaseStockUnit = 'g' | 'ml' | 'each'

/** Hierarchical storage location granularity. */
export type LocationType = 'room' | 'unit' | 'shelf' | 'bin'

/** Stock health status computed from `current_qty` and today's effective par level. */
export type StockStatus = 'ok' | 'low' | 'out'

/** Data-setup issue codes surfaced to managers on Inventory & Checklists. */
export type InventorySetupIssueCode =
  | 'missing_count_unit'
  | 'missing_par'
  | 'missing_batch_yield'
  | 'missing_source_recipe'

/** Single setup gap surfaced for an inventory item. */
export interface InventorySetupIssue {
  code: InventorySetupIssueCode
  label: string
}

/** Transaction ledger event types. */
export type InventoryTxType =
  | 'receive'
  | 'use'
  | 'recipe_run'
  | 'produce'
  | 'adjust'
  | 'count'
  | 'spot_count'
  | 'transfer'
  | 'undo'

/** Par level row for an inventory item (`weekday === null` is the default; `0..6` are Sun..Sat overrides). */
export interface InventoryParLevel {
  id: number
  item_id: number
  weekday: number | null
  par_qty: number
}

/** Status of a parsed ingredient line link in `recipe_ingredient_links`. */
export type IngredientLinkStatus = 'matched' | 'unmatched' | 'ignored' | 'malformed'

/** Heuristic classification assigned by the ingredient extractor. */
export type IngredientClassification =
  | 'ingredient'
  | 'prose'
  | 'malformed_heading'
  | 'malformed_numbered'
  | 'typo_suggestion'
  | 'auto_ignored'

/** Hierarchical storage location row. */
export interface InventoryLocation {
  id: number
  name: string
  location_type: LocationType
  parent_id: number | null
  full_path: string
  notes: string
  created_at: string
}

/** Core inventory item row enriched with computed display metadata. */
export interface InventoryItem {
  id: number
  slug: string
  name: string
  item_type: InventoryItemType
  base_unit: BaseStockUnit
  default_receive_qty: number | null
  default_receive_unit: string | null
  default_count_unit: string | null
  current_qty: number
  /** Effective par level (in `base_unit`) for the current business date, or null if unset. */
  par_qty: number | null
  /** All configured par rows (default + day-of-week overrides) when hydrated. */
  par_levels?: InventoryParLevel[]
  location_id: number | null
  location_path?: string | null
  source_recipe_id: string | null
  /** Base units produced by a single 1x batch of `source_recipe_id` (prepared items). */
  batch_yield_base_qty: number | null
  /** Human-friendly batch yield label (e.g. `"1 batch = 4 bottles"`). */
  batch_label: string
  notes: string
  is_active: number
  created_at: string
  updated_at: string
  formattedQty: string
  status: StockStatus
  recipeCount?: number
  conversions?: InventoryUnitConversion[]
  /** Normalized station/purpose tags (e.g. `coffee-bar`, `syrups`, `sandwich-line`). */
  tags?: string[]
  /** Setup gaps (missing count unit, par, batch yield, or source recipe) surfaced for managers. */
  setupIssues?: InventorySetupIssue[]
}

/** Normalized alias mapping a recipe phrase/synonym to an inventory item. */
export interface InventoryAlias {
  id: number
  item_id: number
  alias_normalized: string
  alias_display: string
}

/** Custom pack or cross-family unit conversion rule for an inventory item. */
export interface InventoryUnitConversion {
  id: number
  item_id: number
  unit_name: string
  to_base_factor: number
  display_amount: string
  notes: string
}

/** Selectable unit option rendered inside `+stockAdjuster` and Bulk Update Mode. */
export interface UnitOption {
  value: string
  label: string
  toBaseFactor: number
  group: 'custom' | 'standard'
}

/** Immutable ledger entry recording a stock change. */
export interface InventoryTransaction {
  id: number
  item_id: number
  item_name?: string
  item_slug?: string
  item_base_unit?: BaseStockUnit
  tx_type: InventoryTxType
  delta_base_qty: number
  resulting_qty: number
  input_display: string
  ref_type: string | null
  ref_id: string | null
  ref_scale: number | null
  actor_user_id: number | null
  actor_username?: string | null
  note: string
  created_at: string
}

/** Stored link between a single recipe ingredient line and an inventory item. */
export interface RecipeIngredientLink {
  id: number
  recipe_id: string
  line_index: number
  raw_line: string
  parsed_name: string
  amount_factor: number | null
  amount_unit: string | null
  item_id: number | null
  status: IngredientLinkStatus
  classification: IngredientClassification
  suggested_fix: string | null
  alt_group: string | null
  is_default: number
  is_optional: number
  note: string
}

/** Intermediate candidate returned by `extractRecipeIngredientLines()` before DB persistence. */
export interface ParsedIngredientCandidate {
  lineIndex: number
  rawLine: string
  parsedName: string
  normalizedName: string
  amountFactor: number | null
  amountUnit: string | null
  status: IngredientLinkStatus
  classification: IngredientClassification
  suggestedFix: string | null
  altGroup: string | null
  isDefault: boolean
  isOptional: boolean
  note: string
}

/** Lightweight highlight payload attached to a recipe page for `< 1 ms` rendering. */
export interface RecipeIngredientHighlight {
  lineIndex: number
  rawLine: string
  parsedName: string
  itemId: number
  itemSlug: string
  itemName: string
  baseUnit: BaseStockUnit
  currentQty: number
  formattedQty: string
  status: StockStatus
  locationPath: string | null
}
