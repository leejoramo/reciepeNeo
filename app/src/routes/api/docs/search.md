# Global Search Index API

## `GET /api/search/index`

Returns a lightweight JSON array of readable recipes, categories, tags, all readable CMS content sections (`blog`, `policies`, `operating`, `maintenance`, and custom sections), and (when the caller has `inventory:read`) active inventory items used by the client-side `Ctrl+K` Global Command Palette for instant fuzzy filtering.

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
    },
    {
      "type": "inventory",
      "id": "inventory:flour",
      "title": "Inventory: Flour",
      "subtitle": "22.68 kg on hand",
      "keywords": "inventory ingredient flour ...",
      "url": "/inventory/flour"
    }
  ]
}
```
