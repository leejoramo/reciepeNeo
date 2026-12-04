# RecipeMD Parser & Validator API

Parse or validate raw RecipeMD Markdown without writing to disk.

## `POST /api/parse?scale=1`

Accepts `{ "content": "---\ntags: dessert\n---\n# Title\n..." }` and returns the parsed `recipe` object plus scaled HTML for `description`, `ingredients`, and `instructions`.

## `POST /api/validate`

Accepts `{ "content": "..." }` and returns `{ "valid": true, "title": "...", "errors": [], "warnings": [] }`.

## `POST /api/check-recipe-path`

Checks whether a target `category/slug` already exists before saving:

```json
{ "category": "dessert", "title": "Creme Brulee" }
```
