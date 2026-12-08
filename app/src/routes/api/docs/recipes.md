# Recipes CRUD API

Manage RecipeMD files stored in the Git-backed `recipes/` repository.

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/info` | `content:read` | API version and collection stats |
| `GET` | `/api/recipes` | `content:read` | List recipes (`?category=`, `?tag=`, `?q=`, `?page=`, `?limit=`) |
| `POST` | `/api/recipes` | `content:create` | Create a recipe from raw RecipeMD `content` or structured JSON |
| `GET` | `/api/recipes/:category/:slug` | `content:read` | Fetch parsed recipe JSON + scaled HTML (`?scale=2`) |
| `PUT` | `/api/recipes/:category/:slug` | `content:edit_own` / `content:edit_any` | Update an existing recipe |
| `DELETE` | `/api/recipes/:category/:slug` | `content:delete` | Delete a recipe and its sibling image folder |

## Authentication & CSRF

Browser write requests must include a valid `x-csrf-token` header (or `_csrf` body field). Machine clients may send `x-api-key: <key>` when `API_KEYS` is configured.
