# recipeNeo Agent Guidelines

## Stack & Conventions
- **Runtime:** Bun 1.4.5+ (TypeScript strict ESM, no optional semicolons, always use `{}` on blocks)
- **Framework:** ElysiaJS + PugJS (`extends /templates/layout`) + Blades CSS (pure Light DOM, no Shadow DOM, no React)
- **Storage:** Hybrid — Unified Git-versioned Markdown repo in `../content` (`CONTENT_DIR`) + `bun:sqlite` in `app/data/recipeserver.sqlite` (migrations `001`–`016`)
- **Security:** Per-request CSP nonces (`ctx.nonce`), CSRF protection on all state-changing routes, zero inline HTML `on*` event handlers, and global `authPlugin` + `requirePermission(...)` on all routes
- **Validation:** Unified server + client jitless Zod v4 validation (`src/shared/schema-builder.ts` + `client-validation.js`) for all schema-driven editors
- **Base Path:** Always use `url('/path')` in Pug and `getBaseURL()` in client TS so `APP_PREFIX` (e.g. `/recipeNeo`) works seamlessly
- **Timezone:** Display user-facing dates/times in Mountain Time (`America/Denver`) via `src/utils/timeZone.ts` (and kitchen business days via `src/utils/businessDay.ts`)
- **Client Build:** Run `bun run build:client` whenever modifying `src/client/**/*.ts` or `src/styles/**/*.css`
- **Verification:** Run `bun run test` (primary full suite: client build, typecheck, JSDoc audit, unit, integration, Playwright E2E + WCAG AA)
- **Commit Messages:** Format the first line as `type(brief commit message)` using standard commit types (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `style`, `perf`, `build`, `ci`), and place any additional details in the commit body on subsequent lines
- **Docs & JSDoc:** Exported symbols under `app/src/` require JSDoc (`bun run rs_tools check-jsdoc`); update `app/src/routes/api/docs/` when modifying `/api/*` routes
- **Scratch Files:** Place temporary scripts exclusively in `app/scratch/`
