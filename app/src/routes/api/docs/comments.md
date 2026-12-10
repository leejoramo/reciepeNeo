# Comments API

Git-backed Markdown comments (`comments.md`) supporting 2-level threading (top-level comments + flat 1-level replies), inline `@mention` avatar pills, 4-emoji single-choice reactions, and thread resolution.

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/comments/mentionable-users` | `content:read` | List active users (`username`, `displayName`) for `@mention` autocomplete |
| `GET` | `/api/comments/assignable-targets` | `content:read` | List eligible active readers (with avatars) and groups for Confirmation pickers (supports `?contentType=&contentId=`) |
| `GET` | `/api/comments/:contentType/:category/:slug` | `content:read` | List rendered comments for an item (`comments`, `canPost`, `isArchived`) |
| `POST` | `/api/comments/:contentType/:category/:slug` | `content:read` | Post a top-level comment, Confirmation (`commentType: "confirmation"`), or 1-level reply (max 5,000 chars) |
| `PUT` | `/api/comments/:contentType/:category/:slug/:commentId` | `content:read` | Edit a comment (comment author only; `403` otherwise) |
| `DELETE` | `/api/comments/:contentType/:category/:slug/:commentId` | `content:read` | Delete a comment (author or Publisher/Super User; cascade-deletes replies) |
| `POST` | `/api/comments/:contentType/:category/:slug/:commentId/reactions` | `content:read` | Toggle a single-choice reaction (`👍`, `❤️`, `🎉`, `👀`) quietly |
| `POST` | `/api/comments/:contentType/:category/:slug/:commentId/resolve` | `content:read` | Toggle `Resolve` / `Reopen` on a top-level thread (creator/admin override on Confirmations) |
| `POST` | `/api/comments/:contentType/:category/:slug/:commentId/respond` | `content:read` | Record a structured user response (e.g. Confirm sign-off); auto-resolves at 100% and clears urgent notification |
| `PUT` | `/api/comments/:contentType/:category/:slug/:commentId/signers` | `content:read` | Update required signers on an open Confirmation (creator/admin only; preserves already-confirmed users) |

## Request Bodies

### Create Comment or Reply (`POST`)

```json
{
  "body": "Hey @sarah try **smoked paprika** here!",
  "parentId": "c_11aa22"
}
```

- `parentId` is optional. Omit for a top-level comment; provide a top-level comment ID to post a 1-level reply.
- Replies to replies return `400`. Replies to a resolved parent or any write on an `Archived` item return `409`.
- Inline `@username` mentions are stored as plain `@username` in `comments.md` and rendered as `{avatar} username` pills in `bodyHtml`.

### Create Confirmation Comment (`POST`)

```json
{
  "body": "Please confirm you reviewed the updated allergen notes.",
  "commentType": "confirmation",
  "targetUsernames": ["sarah", "bob"],
  "targetGroupIds": [2],
  "allActiveUsers": false
}
```

- Top-level only (`parentId` returns `400`) and **Published items only** (Drafts return `409`). Filters assigned users to active readers of the item.
- Confirmations disable `@mentions` and emoji reactions (`POST .../reactions` returns `400`).
- Emits targeted-only urgent `confirmation` notifications (`Review & Confirm` link only on `/notifications`).
- Clicking **Confirm** calls `POST .../respond` (`{ "status": "confirmed" }`), which permanently stamps the user's Mountain Time confirmation, auto-acknowledges their notification, and auto-resolves the thread when 100% of active signers confirm.
- Creator and admins can manually Resolve (locking Confirm and clearing pending notifications), Reopen (restoring pending notifications), or call `PUT .../signers` to add/remove pending signers while keeping confirmed signers locked.

### Toggle Reaction (`POST .../reactions`)

```json
{
  "emoji": "❤️"
}
```

- Allowed emojis: `👍`, `❤️`, `🎉`, `👀`. Selecting another emoji replaces the user's previous reaction; selecting the active emoji removes it.

## Authentication & CSRF

All state-changing requests (`POST`, `PUT`, `DELETE`) require an authenticated session and a valid `x-csrf-token` header (or `_csrf` body field).
