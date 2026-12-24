/**
 * @file Portable configuration types and serialization helpers for the shared Web Accessibility
 * and Developer Toolkit (`app/src/devtools/core/`).
 *
 * Strictly zero host imports so this directory can be extracted verbatim as a shared package
 * or Git submodule across Bun + ElysiaJS + PugJS projects.
 */

/** Configuration for the compile-time Pug AST source & component-class plugin. */
export interface PugSourcePluginConfig {
  /** Absolute repository root used to normalize repo-relative file paths. */
  repoRoot: string
  /** Class prefix prepended to derived component names (e.g. `'rs'` -> `rs-header`). */
  classPrefix: string
  /** Whether to emit `<classPrefix>-*` component classes on boundary roots (dev + prod). */
  includeComponentClasses: boolean
  /** Whether to emit dev-only `data-src="<file>:<line>"` attributes. */
  includeDevDataSrc: boolean
  /** Leading relative path prefix stripped when deriving component class names. */
  stripPathPrefix?: string
  /** Template directory prefix identifying widget templates (e.g. `'templates/fields/'`). */
  widgetDirPrefix?: string
  /** Optional explicit widget template base names (used when widgets share `templates/`). */
  widgetTemplateNames?: readonly string[]
  /** Extra CSS classes treated as meaningful component boundaries for `data-src`. */
  keyComponentClasses?: readonly string[]
}

/** Input passed to `computePageBodyClasses()`. */
export interface PageBodyClassInput {
  requestPath?: string
  baseURL?: string
  statusCode?: number | string
  isPrintMode?: boolean
  context?: Record<string, unknown>
}

/** Configuration for semantic `<body>` class resolution. */
export interface PageBodyClassConfig {
  /** Root application class always emitted on `<body>` (e.g. `'recipeNeo'`). */
  appClass: string
  /**
   * Optional host-specific classifier returning extra semantic classes for a normalized path
   * (e.g. section, content type, or form mode classes).
   */
  classifyPath?: (segments: string[], input: PageBodyClassInput) => string[]
}

/** Configuration for the Smart Semantic CSS Selector generator. */
export interface SmartCssSelectorConfig {
  /** Component class prefix including trailing dash (e.g. `'rs-'`, `'fm-'`). */
  componentClassPrefix: string
  /** Root application body class excluded from concise root selectors. */
  appBodyClass: string
  /** Optional regex patterns (strings) matching utility/layout noise classes to omit. */
  noiseClassPatterns?: readonly string[]
  /** Optional explicit extra noise class names to omit. */
  extraNoiseClasses?: readonly string[]
  /** Preferred semantic attributes to include in selector segments. */
  preferredAttrs?: readonly string[]
  /** Structural root IDs always treated as good anchors. */
  structuralRootIds?: readonly string[]
}

/** Configuration for the server-side Host Editor Bridge service & handlers. */
export interface EditorBridgeConfig {
  /** Absolute path to the repository root on disk. */
  repoRoot: string
  /** Top-level JSON key containing field definitions in `schema.json` (e.g. `'fields'` or `'schema'`). */
  schemaFieldsKey: string
  /** Returns true strictly in development mode. */
  isDev: () => boolean
  /** Optional direct editor command (e.g. `'zed'`) for native non-container dev. */
  directEditorCmd?: string
  /** Human-readable host daemon launch command shown in offline hints. */
  bridgeHelpCommand: string
}

/** Serialized runtime configuration embedded in `<script id="devtools-runtime-config">`. */
export interface DevtoolsClientRuntimeConfig {
  appName: string
  storagePrefix: string
  assetsPrefix: string
  baseUrlMetaName: string
  csrfMetaName: string
  devEnabled: boolean
  a11yEnabled: boolean
  bridgeEndpoint: string
  bridgeHelpCommand: string
  themeStorageKey?: string
  themeDefault?: string
  selector: SmartCssSelectorConfig
}

/** Filesystem paths used by the CLI Accessibility Audit runner and dashboard service. */
export interface A11yAuditPaths {
  /** Directory containing gitignored generated reports (`latest.json`, `latest.md`, `archive/`). */
  reportsDir: string
  /** Directory containing git-tracked baseline files (`baseline.json`, `history.jsonl`, `progress.md`, `exclusions.json`). */
  baselineDir: string
}

/** Theme preset definition for multi-theme Playwright accessibility sweeps. */
export interface A11yThemePreset {
  /** Canonical theme key (e.g. `'neo'`, `'neo-dark'`). */
  id: string
  /** Display label in reports and dashboard. */
  label: string
  /** Whether this is the default theme (used to avoid prefixing default target keys). */
  isDefault?: boolean
}

/** Single route or view target discovered for an accessibility sweep. */
export interface A11yRouteTarget {
  /** Human-readable route identifier (e.g. `'recipes'`, `'inventory'`, `'admin/users'`). */
  route: string
  /** Path relative to the server base URL (e.g. `'/recipes'`). */
  path: string
  /** True for authenticated admin-only pages (displayed with an Admin badge on dashboard). */
  adminOnly?: boolean
  /** True when the route is public and should be swept without authenticated cookies. */
  publicRoute?: boolean
  /** Optional theme ID override for this target. */
  theme?: string
  /** Optional interactive state hook name executed before running `axe`. */
  interactiveState?: string
}

/**
 * Safely serializes `DevtoolsClientRuntimeConfig` for embedding inside a
 * `<script type="application/json">` tag, preventing `</script>` breakouts.
 *
 * @param config - Runtime configuration object
 * @returns Escaped JSON string safe for HTML script embedding
 */
export function serializeClientRuntimeConfig(config: DevtoolsClientRuntimeConfig): string {
  return JSON.stringify(config)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}
