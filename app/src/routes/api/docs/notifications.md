# Notifications & Atom Feeds API

Hybrid watermark + explicit `@mention` acknowledgment notification hub with per-item thread muting and private token-authenticated Atom 1.0 feeds.

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/notifications/count` | `content:read` | Return `{ needsAckCount, unreadCount, totalBadgeCount }` for the current user |
| `POST` | `/api/notifications/:id/ack` | `content:read` | Explicitly acknowledge a direct `@mention` notification and return updated counts |
| `POST` | `/api/notifications/mark-read` | `content:read` | Advance bulk read watermark for a category (`comment`, `task`, `calendar`, `content_updated`, `system_alert`); never clears unacknowledged `@mentions` |
| `POST` | `/api/notifications/mute` | `content:read` | Toggle per-item thread muting (`{ contentType, contentId }`); direct `@mentions` still break through |
| `POST` | `/api/notifications/feed-token/rotate` | `content:read` | Generate or rotate the user's private Atom feed token and return `feedUrl` & `mentionsFeedUrl` |
| `POST` | `/api/notifications/feed-token/revoke` | `content:read` | Revoke the user's active Atom feed token immediately |
| `GET` | `/feeds/notifications/:token.atom` | Private Token | Publicly reachable Atom 1.0 XML feed (`?type=mention` filters to direct `@mentions` only); rate-limited (60/min/IP) |

## Atom Feed Permanence & Login Freshness

- **Token-Free Feed `<id>`:** Every user's Atom feed uses a permanent token-free `<id>` (`urn:recipeneo:feed:notifications:<userId>`), so rotating the secret feed token never resets reader state.
- **Permanent Entry GUIDs:** Each notification event stores an immutable UUIDv7 (`urn:uuid:<guid>`), ensuring items are never resent as new.
- **Inactivity Re-Auth Notice (`FEED_MAX_INACTIVE_DAYS`, default `30`):** If the feed owner has not interactively logged in within `FEED_MAX_INACTIVE_DAYS` days (`0` disables), the feed returns `200 OK` with a single deterministic re-authentication notice entry pointing to `/login` without altering any real notification GUIDs. Signing back in immediately resumes normal feed delivery.

## Request Examples

### Mark Category Read (`POST /api/notifications/mark-read`)

```json
{
  "category": "comment"
}
```

### Toggle Thread Mute (`POST /api/notifications/mute`)

```json
{
  "contentType": "recipes",
  "contentId": "dessert/creme-brulee"
}
```

## Authentication & CSRF

All `/api/notifications/*` `POST` endpoints require an authenticated session and a valid `x-csrf-token` header. The `/feeds/notifications/:token.atom` endpoint authenticates via its revocable per-user token and requires no session cookie.
