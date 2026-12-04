# recipeNeo Agent Guidelines

## Stack & Conventions
- **Runtime:** Bun 1.4.5+ (TypeScript strict ESM, no optional semicolons, always use `{}` on blocks)
- **Framework:** ElysiaJS + PugJS (`extends /templates/layout`) + Blades CSS (pure Light DOM, no Shadow DOM, no React)
- **Storage:** Hybrid — Git-versioned Markdown in `../recipes` + `bun:sqlite` in `app/data/recipeserver.sqlite`
- **Security:** Per-request CSP nonces (`ctx.nonce`), CSRF protection on all state-changing routes, zero inline HTML `on*` event handlers, and global `authPlugin` + `requirePermission(...)` on all routes
- **Base Path:** Always use `url('/path')` in Pug and `getBaseURL()` in client TS so `APP_PREFIX` (e.g. `/recipeNeo`) works seamlessly
- **Timezone:** Display user-facing dates/times in Mountain Time (`America/Denver`) via `src/utils/timeZone.ts`
- **Client Build:** Run `bun run build:client` whenever modifying `src/client/**/*.ts`
- **Scratch Files:** Place temporary scripts exclusively in `app/scratch/`
