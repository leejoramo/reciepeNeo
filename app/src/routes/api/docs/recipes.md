# Recipes CRUD API

Manage RecipeMD files stored in the unified Git-backed `content/recipes/` repository.

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/info` | `content:read` | API version and collection stats |
| `GET` | `/api/recipes` | `content:read` | List recipes (`?category=`, `?tag=`, `?q=`, `?page=`, `?limit=`) |
| `POST` | `/api/recipes` | `content:create` | Create a recipe from raw RecipeMD `content` or structured JSON |
| `GET` | `/api/recipes/:category/:slug` | `content:read` | Fetch parsed recipe JSON + scaled HTML (`?scale=2`) |
| `PUT` | `/api/recipes/:category/:slug` | `content:edit` (or `Owner` on own Draft) | Update an existing recipe (enforces `workflow.md` & `readonlyIf`) |
| `DELETE` | `/api/recipes/:category/:slug` | `content:delete` | Delete a recipe and its co-located page-bundle |

## Authentication & CSRF

Browser write requests must include a valid `x-csrf-token` header (or `_csrf` body field). Machine-to-machine clients may authenticate using a user-bound SQLite API token (managed in `/admin/users` under `system:tokens`) via `x-api-key: <token>` or `Authorization: Bearer <token>`.
