# Comments API

Git-backed Markdown comments (`comments.md`) supporting 2-level threading (top-level comments + flat 1-level replies), inline `@mention` avatar pills, 4-emoji single-choice reactions, and thread resolution.

## Endpoints

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/comments/mentionable-users` | `content:read` | List active users (`username`, `displayName`) for `@mention` autocomplete |
| `GET` | `/api/comments/:contentType/:category/:slug` | `content:read` | List rendered comments for an item (`comments`, `canPost`, `isArchived`) |
| `POST` | `/api/comments/:contentType/:category/:slug` | `content:read` | Post a top-level comment or 1-level reply (max 5,000 chars) |
| `PUT` | `/api/comments/:contentType/:category/:slug/:commentId` | `content:read` | Edit a comment (comment author only; `403` otherwise) |
| `DELETE` | `/api/comments/:contentType/:category/:slug/:commentId` | `content:read` | Delete a comment (author or Publisher/Super User; cascade-deletes replies) |
| `POST` | `/api/comments/:contentType/:category/:slug/:commentId/reactions` | `content:read` | Toggle a single-choice reaction (`👍`, `❤️`, `🎉`, `👀`) quietly |
| `POST` | `/api/comments/:contentType/:category/:slug/:commentId/resolve` | `content:read` | Toggle `Resolve` / `Reopen` on a top-level thread (blocked on replies) |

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

### Toggle Reaction (`POST .../reactions`)

```json
{
  "emoji": "❤️"
}
```

- Allowed emojis: `👍`, `❤️`, `🎉`, `👀`. Selecting another emoji replaces the user's previous reaction; selecting the active emoji removes it.

## Authentication & CSRF

All state-changing requests (`POST`, `PUT`, `DELETE`) require an authenticated session and a valid `x-csrf-token` header (or `_csrf` body field).
