# Global Search Index API

## `GET /api/search/index`

Returns a lightweight JSON array of recipes, categories, and tags used by the client-side `Ctrl+K` Global Command Palette for instant fuzzy filtering.

```json
{
  "items": [
    {
      "type": "recipe",
      "id": "dessert/creme-brulee",
      "title": "Creme Brulee",
      "subtitle": "dessert · vegetarian, dessert, star",
      "keywords": "creme brulee dessert vegetarian star ...",
      "url": "/recipes/dessert/creme-brulee"
    }
  ]
}
```
