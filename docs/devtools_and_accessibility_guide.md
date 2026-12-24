# Portable Web Accessibility & Developer Toolkit

`recipeNeo` ships a modular, project-agnostic Accessibility & Developer Toolkit located in `app/src/devtools/core/` with **zero host imports** (verified automatically by `tests/unit/devtools/portabilityBoundary.test.ts`). All `recipeNeo`-specific configuration lives in a single adapter file: [recipeNeoAdapter.ts](../app/src/devtools/recipeNeoAdapter.ts).

---

## 1. Quickstart Commands (`cd app`)

```bash
bun run test                  # Full 7-stage suite (includes advisory A11y sweep at [7/7])
bun run test:dev              # Fast inner-loop suite (--skip-a11y)
bun run test:a11y             # Pooled read-only WCAG 2.1 AA sweep (Neo + Neo Dark)
bun run test:a11y:baseline    # Snapshot baseline.json & record progress history
bun run test:a11y:report      # Instant zero-browser breakdown of baseline.json
bun run test:a11y:history     # Instant zero-browser trend table from history.jsonl
```

Optional flags for `rs_tools a11y` / `bun run test:a11y`:
- `--filter=<substring>` — sweep only matching routes (fast targeted re-check)
- `--themes=neo,neo-dark,neo2,neo2-dark` — override theme list
- `--url=http://127.0.0.1:5003` — sweep an already-running server instead of the ephemeral seeded server
- `--fail-on=none|critical|serious|new` — opt-in CI failure gate (default: `none`)

---

## 2. In-Browser Unified Inspector Dock

Authorized users get a single, CSS-framework-agnostic floating dock (`.dt-*`, auto light/dark, print-hidden) that lazy-loads **zero bytes** until activated:

- **`Alt+Shift+D`** (or **Tools ▾ → Dev Inspector**, dev-only): hover highlights `[data-src]` `.pug` boundaries, `Alt+Click` pins, displays page `<body>` context, Smart Semantic CSS Selector + **Copy CSS**, ancestor component chain, and 1-click **Open `.pug`** / **Open `schema.json`**.
- **`Alt+Shift+A`** (or **`/admin/accessibility` → Enable Visual A11y Inspector**, `system:health` / Super User): lazily loads same-origin `/static/vendor/js/axe.min.js`, draws severity-coded outlines, filters by rule / Best-Practice, and includes **Open `.pug`** / **Open `schema.json`** links when running in dev mode.
- **Corner Swap (`↙` / `↘`)**, **Minimize (`−` / `+`)**, and **Off** persist in `localStorage` under `rs_dt_*`.

---

## 3. Host Editor Bridge (`scripts/editor-bridge.py`)

When running inside Podman (or remotely), start the zero-dependency host daemon to open files directly from the browser Inspector:

```bash
# Default: Zed GUI (reads DEV_BRIDGE_TOKEN from app/.env)
./scripts/editor-bridge.py --from-env --editor zed

# Fresh CLI or VS Code / Cursor
./scripts/editor-bridge.py --from-env --editor fresh
./scripts/editor-bridge.py --from-env --editor code

# Polling fallback or formMakerNeo SOPS compatibility
./scripts/editor-bridge.py --from-env --poll
./scripts/editor-bridge.py --from-sops --url https://laj-dev3.mesa.k12.co.us/formMakerNeo
```

When running Bun natively on macOS, you can optionally skip the daemon by setting `DEV_BRIDGE_DIRECT_EDITOR=zed` (or `code` / `cursor`) in `app/.env`.

---

## 4. Compile-Time Component Classes & Annotations

- **Always On (dev + prod):** Filename-derived `rs-*` component classes (e.g. `rs-layout`, `rs-widget-tiptapEditor`) and semantic `<body>` classes (`recipeNeo`, `page-home`, `section-recipes`, `mode-edit`, `mode-print`, `error-404`). Disable with `DISABLE_PUG_SOURCE_ANNOTATIONS=true`.
- **Strictly Development-Only (`APP_ENV=development`):** `data-src="app/src/.../file.pug:line"` plus `data-field`, `data-widget`, and `data-schema` on schema-rendered form widgets.

---

## 5. Reusing `devtools/core/` in `formMakerNeo`

To adopt this toolkit in `formMakerNeo`:
1. Extract `app/src/devtools/core/` and `scripts/editor-bridge.py` as a shared package or Git submodule.
2. Add a thin `formMakerNeoAdapter.ts` setting:
   - `classPrefix: 'fm'`, `appClass: 'formMakerNeo'`, `storagePrefix: 'd51_dt'`
   - `assetsPrefix: '/public'`, `baseUrlMetaName: 'base-url'`
   - `schemaFieldsKey: 'schema'`, `widgetDirPrefix: 'templates/'`
   - `bridgeHelpCommand: './scripts/editor-bridge.py --from-sops'`
3. Mount the 4 Web-Standard `editorBridgeHandlers.ts` endpoints inside a thin Elysia router.
