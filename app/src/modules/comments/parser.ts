/**
 * @file Parser, serializer, mention extractor, and strict inline-only Bun `HTMLRewriter`
 * sanitizer for `comments.md` files.
 */

import { randomBytes } from 'node:crypto'
import {
  ALLOWED_REACTION_EMOJIS,
  type CommentEntry,
  type CommentResponseEntry,
  type CommentThread,
  type ReactionEmoji,
} from './types'

const COMMENT_HEADER_RE =
  /^(#{2,3})\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s+·\s+@([a-zA-Z0-9._-]+)\s+·\s+id:([a-zA-Z0-9_-]+)(?:\s+·\s+reply-to:([a-zA-Z0-9_-]+))?(?:\s+·\s+type:([a-zA-Z0-9_-]+))?(?:\s+·\s+edited:(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}))?\s*$/

const DROP_WITH_CONTENT = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'svg',
  'math',
  'template',
  'noscript',
  'meta',
  'link',
  'base',
  'img',
  'hr',
  'table',
])

const ALLOWED_INLINE_TAGS = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  's',
  'del',
  'code',
  'a',
  'span',
])

/**
 * Generates a short unique comment ID (`c_<6hex>`).
 *
 * @returns Comment identifier string
 */
export function generateCommentId(): string {
  return `c_${randomBytes(3).toString('hex')}`
}

/**
 * Extracts unique lowercase `@username` mentions from comment Markdown,
 * ignoring email addresses (e.g. `lee@joramo.com`) and `#tags`.
 *
 * @param markdown - Comment Markdown source
 * @returns Deduplicated lowercase username array
 */
export function extractMentions(markdown: string): string[] {
  if (!markdown) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  const re = /(?:^|[^\w@])@([a-zA-Z0-9][a-zA-Z0-9._-]{0,31})\b/g
  let match = re.exec(markdown)
  while (match) {
    const uname = match[1].toLowerCase()
    if (!seen.has(uname)) {
      seen.add(uname)
      result.push(uname)
    }
    match = re.exec(markdown)
  }
  return result
}

/**
 * Flattens disallowed block-level Markdown syntax (headings, blockquotes, lists, code fences,
 * horizontal rules) into clean paragraph + inline Markdown before storing in `comments.md`.
 *
 * @param rawMarkdown - Incoming comment Markdown from browser or API
 * @returns Clean paragraph + inline-only Markdown
 */
export function stripBlockMarkdown(rawMarkdown: string): string {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return ''
  }

  const outLines: string[] = []
  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim()
    // Drop fenced code delimiters and horizontal rules
    if (/^```/.test(trimmed) || /^~~~/.test(trimmed) || /^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      continue
    }
    // Repeatedly strip leading heading hashes, blockquote markers, list prefixes, and Markdown images
    // so nested markers like `>> reactions:` or `## ## 2026-...` can never spoof comments.md metadata
    let cleaned = rawLine.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    let prev = ''
    while (cleaned !== prev) {
      prev = cleaned
      cleaned = cleaned
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
    }
    outLines.push(cleaned)
  }

  return outLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const REACTIONS_LINE_RE = /^>\s*reactions:\s*(.*)$/i
const RESPONSE_LINE_RE =
  /^>\s*response:\s*@([a-zA-Z0-9._-]+)\s+·\s+([a-zA-Z0-9_-]+)(?:\s+·\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}))?\s*$/i
const RESOLVED_LINE_RE =
  /^>\s*resolved:\s*@([a-zA-Z0-9._-]+)\s+·\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s*$/i

const ALLOWED_REACTION_SET = new Set<string>(ALLOWED_REACTION_EMOJIS)

/**
 * Checks whether a string is one of the 4 curated reaction emojis (`👍`, `❤️`, `🎉`, `👀`).
 *
 * @param emoji - Candidate emoji string
 * @returns True if emoji is allowed
 */
export function isAllowedReactionEmoji(emoji: string): emoji is ReactionEmoji {
  return ALLOWED_REACTION_SET.has(emoji)
}

/**
 * Normalizes a reactions map so only allowed emojis are kept, usernames are lowercase & deduplicated,
 * and each user holds at most one reaction emoji per comment.
 *
 * @param raw - Raw reactions map
 * @returns Normalized `Record<string, string[]>` (omitting empty buckets)
 */
export function normalizeReactionsMap(raw?: Record<string, string[]>): Record<string, string[]> {
  const claimedUsers = new Set<string>()
  const out: Record<string, string[]> = {}

  for (const emoji of ALLOWED_REACTION_EMOJIS) {
    const users = raw?.[emoji]
    if (!Array.isArray(users)) {
      continue
    }
    for (const u of users) {
      const cleaned = u.trim().replace(/^@+/, '').toLowerCase()
      if (!cleaned || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(cleaned) || claimedUsers.has(cleaned)) {
        continue
      }
      claimedUsers.add(cleaned)
      if (!out[emoji]) {
        out[emoji] = []
      }
      out[emoji].push(cleaned)
    }
  }

  return out
}

/**
 * Parses a comma-separated list of `@username` handles from a reaction footer segment.
 *
 * @param rawList - Raw text containing `@username` handles
 * @returns Deduplicated lowercase username array
 */
function parseUserHandleList(rawList: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const token of rawList.split(/[,\s]+/)) {
    const cleaned = token.trim().replace(/^@+/, '').toLowerCase()
    if (!cleaned || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(cleaned)) {
      continue
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned)
      result.push(cleaned)
    }
  }
  return result
}

/**
 * Parses a `> reactions: 👍 @a, @b | ❤️ @c` footer line into a normalized reactions map.
 *
 * @param rawLine - Raw text following `> reactions:`
 * @returns Normalized reactions map
 */
function parseReactionsLine(rawLine: string): Record<string, string[]> {
  const rawMap: Record<string, string[]> = {}
  for (const segment of rawLine.split('|')) {
    const trimmed = segment.trim()
    if (!trimmed) {
      continue
    }
    const firstSpace = trimmed.search(/\s/)
    if (firstSpace === -1) {
      continue
    }
    const emoji = trimmed.slice(0, firstSpace).trim()
    const rest = trimmed.slice(firstSpace + 1).trim()
    if (!isAllowedReactionEmoji(emoji)) {
      continue
    }
    const users = parseUserHandleList(rest)
    if (users.length > 0) {
      rawMap[emoji] = [...(rawMap[emoji] ?? []), ...users]
    }
  }
  return normalizeReactionsMap(rawMap)
}

/**
 * Groups a flat array of comments into 2-level `{ parent, replies }` threads
 * split into `visibleThreads` and `olderResolvedThreads` (resolved >= 7 days ago).
 *
 * @param comments - Flat ordered list of comments
 * @returns `{ threads, visibleThreads, olderResolvedThreads }`
 */
export function groupCommentThreads<
  T extends { id: string; parentId?: string; isCollapsedResolved?: boolean },
>(
  comments: T[],
): {
  threads: CommentThread<T>[]
  visibleThreads: CommentThread<T>[]
  olderResolvedThreads: CommentThread<T>[]
} {
  const parentIds = new Set(comments.filter((c) => !c.parentId).map((c) => c.id))
  const repliesByParent = new Map<string, T[]>()

  for (const c of comments) {
    if (c.parentId && parentIds.has(c.parentId)) {
      const bucket = repliesByParent.get(c.parentId) ?? []
      bucket.push(c)
      repliesByParent.set(c.parentId, bucket)
    }
  }

  const threads: CommentThread<T>[] = comments
    .filter((c) => !c.parentId || !parentIds.has(c.parentId))
    .map((parent) => ({
      parent,
      replies: repliesByParent.get(parent.id) ?? [],
    }))

  return {
    threads,
    visibleThreads: threads.filter((t) => !t.parent.isCollapsedResolved),
    olderResolvedThreads: threads.filter((t) => Boolean(t.parent.isCollapsedResolved)),
  }
}

/**
 * Computes 1-2 uppercase initials from a user's display name or username for circular avatars.
 *
 * @param displayName - User's full display name (e.g. `Betty Cooper`)
 * @param fallbackUsername - Fallback username if displayName is blank
 * @returns 1-2 character uppercase initials (e.g. `BC`)
 */
export function getAuthorInitials(displayName: string, fallbackUsername: string): string {
  const source = (displayName || fallbackUsername || '?').trim()
  const words = source.split(/[\s._-]+/).filter(Boolean)
  if (words.length >= 2) {
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase()
}

/**
 * Parses a `comments.md` file into ordered `CommentEntry[]` records.
 *
 * @param raw - Raw `comments.md` text
 * @returns Chronological array of CommentEntry records
 */
export function parseCommentsMarkdown(raw: string): CommentEntry[] {
  if (!raw || !raw.trim()) {
    return []
  }

  const entries: CommentEntry[] = []
  let current: {
    id: string
    parentId?: string
    commentType?: string
    timestamp: string
    author: string
    editedAt?: string
    lines: string[]
    reactions: Record<string, string[]>
    responses: Map<string, CommentResponseEntry>
    resolvedBy?: string
    resolvedAt?: string
  } | null = null

  const flush = (): void => {
    if (!current) {
      return
    }
    const bodyMarkdown = current.lines.join('\n').trim()
    const reactions = normalizeReactionsMap(current.reactions)
    const hasReactions = Object.keys(reactions).length > 0
    const responses = !current.parentId ? Array.from(current.responses.values()) : []
    const commentType =
      !current.parentId && current.commentType && current.commentType !== 'comment'
        ? current.commentType
        : undefined
    entries.push({
      id: current.id,
      ...(current.parentId ? { parentId: current.parentId } : {}),
      ...(commentType ? { commentType } : {}),
      timestamp: current.timestamp,
      author: current.author,
      ...(current.editedAt ? { editedAt: current.editedAt } : {}),
      bodyMarkdown,
      mentions: extractMentions(bodyMarkdown),
      ...(hasReactions ? { reactions } : {}),
      ...(responses.length > 0 ? { responses } : {}),
      ...(!current.parentId && current.resolvedBy && current.resolvedAt
        ? { resolvedBy: current.resolvedBy, resolvedAt: current.resolvedAt }
        : {}),
    })
    current = null
  }

  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(COMMENT_HEADER_RE)
    if (match) {
      flush()
      current = {
        timestamp: match[2],
        author: match[3].toLowerCase(),
        id: match[4],
        parentId: match[5] || undefined,
        commentType: match[6]?.toLowerCase() || undefined,
        editedAt: match[7] || undefined,
        lines: [],
        reactions: {},
        responses: new Map(),
      }
      continue
    }
    if (current) {
      const reactionsMatch = line.match(REACTIONS_LINE_RE)
      if (reactionsMatch) {
        const parsed = parseReactionsLine(reactionsMatch[1] || '')
        for (const [emoji, users] of Object.entries(parsed)) {
          current.reactions[emoji] = [...(current.reactions[emoji] ?? []), ...users]
        }
        continue
      }
      const responseMatch = line.match(RESPONSE_LINE_RE)
      if (responseMatch) {
        const uname = responseMatch[1].toLowerCase()
        const status = responseMatch[2].toLowerCase()
        const ts = responseMatch[3] || undefined
        current.responses.set(uname, {
          username: uname,
          status,
          ...(ts ? { timestamp: ts } : {}),
        })
        continue
      }
      const resolvedMatch = line.match(RESOLVED_LINE_RE)
      if (resolvedMatch) {
        current.resolvedBy = resolvedMatch[1].toLowerCase()
        current.resolvedAt = resolvedMatch[2]
        continue
      }
      current.lines.push(line)
    }
  }
  flush()

  return entries
}

/**
 * Serializes `CommentEntry[]` into canonical `comments.md` Markdown.
 * Returns an empty string when `comments` is empty so the store can remove `comments.md`.
 *
 * @param comments - Ordered CommentEntry list
 * @returns Canonical `comments.md` text (or `''` if empty)
 */
export function serializeCommentsMarkdown(comments: CommentEntry[]): string {
  if (comments.length === 0) {
    return ''
  }

  // Group 1-level replies directly beneath their parent `##` comment in chronological order
  const topLevel: CommentEntry[] = []
  const repliesByParent = new Map<string, CommentEntry[]>()
  const parentIds = new Set(comments.filter((c) => !c.parentId).map((c) => c.id))

  for (const c of comments) {
    if (c.parentId && parentIds.has(c.parentId)) {
      const bucket = repliesByParent.get(c.parentId) ?? []
      bucket.push(c)
      repliesByParent.set(c.parentId, bucket)
    } else {
      topLevel.push(c)
    }
  }

  const formatEntry = (c: CommentEntry): string => {
    const isReply = Boolean(c.parentId && parentIds.has(c.parentId))
    const hashes = isReply ? '###' : '##'
    const replyPart = isReply ? ` · reply-to:${c.parentId}` : ''
    const typePart =
      !isReply && c.commentType && c.commentType !== 'comment'
        ? ` · type:${c.commentType.toLowerCase()}`
        : ''
    const editedPart = c.editedAt ? ` · edited:${c.editedAt}` : ''
    const header = `${hashes} ${c.timestamp} · @${c.author} · id:${c.id}${replyPart}${typePart}${editedPart}`
    const body = c.bodyMarkdown.trim()
    const normalizedReactions = normalizeReactionsMap(c.reactions)
    const reactionSegments: string[] = []
    for (const emoji of ALLOWED_REACTION_EMOJIS) {
      const users = normalizedReactions[emoji]
      if (users && users.length > 0) {
        reactionSegments.push(`${emoji} ${users.map((u) => `@${u}`).join(', ')}`)
      }
    }
    const footerLines: string[] = []
    if (!isReply && Array.isArray(c.responses) && c.responses.length > 0) {
      for (const r of c.responses) {
        const uname = r.username.trim().toLowerCase()
        const status = r.status.trim().toLowerCase()
        if (!uname || !status) {
          continue
        }
        const tsPart = r.timestamp ? ` · ${r.timestamp}` : ''
        footerLines.push(`> response: @${uname} · ${status}${tsPart}`)
      }
    }
    if (reactionSegments.length > 0) {
      footerLines.push(`> reactions: ${reactionSegments.join(' | ')}`)
    }
    if (!isReply && c.resolvedBy && c.resolvedAt) {
      footerLines.push(`> resolved: @${c.resolvedBy.toLowerCase()} · ${c.resolvedAt}`)
    }
    const footer = footerLines.length > 0 ? `\n\n${footerLines.join('\n')}` : ''
    return `${header}\n\n${body}${footer}`
  }

  const blocks: string[] = []
  for (const parent of topLevel) {
    blocks.push(formatEntry(parent))
    const replies = repliesByParent.get(parent.id) ?? []
    for (const reply of replies) {
      blocks.push(formatEntry(reply))
    }
  }

  return `# Comments\n\n${blocks.join('\n\n')}\n`
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&colon;?/gi, ':')
    .replace(/&tab;?/gi, '\t')
    .replace(/&newline;?/gi, '\n')
    .replace(/&amp;/gi, '&')
}

function isSafeLinkHref(rawHref: string): boolean {
  const compact = decodeEntities(rawHref).replace(/[\u0000-\u0020\u007f]+/g, '')
  if (!compact || compact.startsWith('//')) {
    return false
  }
  if (compact.startsWith('/') || compact.startsWith('#')) {
    return true
  }
  const match = compact.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
  if (!match) {
    return false
  }
  const scheme = match[1].toLowerCase()
  return scheme === 'http' || scheme === 'https' || scheme === 'mailto'
}

/** Minimal user profile used to render inline `@mention` pills and signer avatars. */
export interface MentionUserProfile {
  displayName: string
  avatarUrl: string | null
  initials?: string
  isActive?: boolean
}

function escapeHtmlAttr(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Renders comment Markdown into strictly sanitized inline-only HTML using native
 * `Bun.markdown.html` + Bun's native `HTMLRewriter`, and optionally replaces `@username` mentions
 * with inline `{avatar} username` pills.
 *
 * @param markdown - Comment Markdown text
 * @param mentionUsers - Optional map of lowercase username -> profile (or set of valid usernames)
 * @param options - Optional rendering flags (`disableMentions: true` leaves `@text` literal)
 * @returns Sanitized inline HTML string
 */
export function renderCommentHtml(
  markdown: string,
  mentionUsers?: ReadonlyMap<string, MentionUserProfile> | ReadonlySet<string>,
  options?: {
    disableMentions?: boolean
    ackedUsernames?: ReadonlySet<string>
    authorUsername?: string
  },
): string {
  const cleaned = stripBlockMarkdown(markdown)
  if (!cleaned) {
    return ''
  }

  const rawHtml = Bun.markdown.html(cleaned, {
    tables: false,
    autolinks: true,
    strikethrough: true,
  })

  // 1. Strict inline-only HTMLRewriter allowlist
  const sanitized = new HTMLRewriter()
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase()
        if (DROP_WITH_CONTENT.has(tag)) {
          el.remove()
          return
        }
        if (!ALLOWED_INLINE_TAGS.has(tag)) {
          el.removeAndKeepContent()
          return
        }
        for (const [rawName, rawVal] of Array.from(el.attributes)) {
          const name = rawName.toLowerCase()
          if (tag === 'a' && name === 'href') {
            if (isSafeLinkHref(rawVal)) {
              el.setAttribute('rel', 'noopener noreferrer')
            } else {
              el.setAttribute('href', '#')
            }
            continue
          }
          if (tag === 'span' && (name === 'class' || name === 'data-mention')) {
            continue
          }
          el.removeAttribute(rawName)
        }
      },
    })
    .onDocument({
      comments(c) {
        c.remove()
      },
    })
    .transform(rawHtml)

  // 2. Highlight @mentions in text outside HTML tags / <code> / <a> unless disabled (e.g. Confirmations)
  if (options?.disableMentions) {
    return sanitized
  }
  return highlightMentionsInHtml(
    sanitized,
    mentionUsers,
    options?.ackedUsernames,
    options?.authorUsername,
  )
}

function buildMentionPillHtml(
  lower: string,
  profile?: MentionUserProfile,
  ackState?: 'acked' | 'pending',
): string {
  const safeUrl =
    profile?.avatarUrl && profile.avatarUrl.startsWith('/') ? profile.avatarUrl : null
  const cls =
    ackState === 'acked'
      ? 'mention is-acked'
      : ackState === 'pending'
        ? 'mention is-pending'
        : 'mention'
  const title =
    ackState === 'acked'
      ? `@${lower} · Acknowledged`
      : ackState === 'pending'
        ? `@${lower} · Pending acknowledgment`
        : `@${lower}`
  const statusHtml =
    ackState === 'acked'
      ? `<span class="mention-ack-status" aria-hidden="true">✓</span><span class="sr-only"> (acknowledged)</span>`
      : ackState === 'pending'
        ? `<span class="mention-ack-status" aria-hidden="true">○</span><span class="sr-only"> (pending)</span>`
        : ''
  const avatarHtml = safeUrl
    ? `<img class="mention-avatar-img" src="${escapeHtmlAttr(safeUrl)}" alt="" width="26" height="26">`
    : `<span class="mention-avatar" aria-hidden="true">@</span>`
  return `<span class="${cls}" data-mention="${lower}" title="${escapeHtmlAttr(title)}">${avatarHtml}${lower}${statusHtml}</span>`
}

function highlightMentionsInHtml(
  html: string,
  mentionUsers?: ReadonlyMap<string, MentionUserProfile> | ReadonlySet<string>,
  ackedUsernames?: ReadonlySet<string>,
  authorUsername?: string,
): string {
  const authorLower = authorUsername ? authorUsername.trim().toLowerCase() : ''
  let inCode = false
  let inAnchor = false
  // Split into HTML tags vs text runs
  return html
    .split(/(<[^>]+>)/g)
    .map((segment) => {
      if (segment.startsWith('<')) {
        const lower = segment.toLowerCase()
        if (lower.startsWith('<code')) {
          inCode = true
        } else if (lower.startsWith('</code')) {
          inCode = false
        } else if (lower.startsWith('<a')) {
          inAnchor = true
        } else if (lower.startsWith('</a')) {
          inAnchor = false
        }
        return segment
      }
      if (inCode || inAnchor || !segment.includes('@')) {
        return segment
      }
      return segment.replace(
        /(^|[^\w@])@([a-zA-Z0-9][a-zA-Z0-9._-]{0,31})\b/g,
        (full, prefix: string, uname: string) => {
          const lower = uname.toLowerCase()
          const ackState: 'acked' | 'pending' | undefined =
            ackedUsernames && lower !== authorLower
              ? ackedUsernames.has(lower)
                ? 'acked'
                : 'pending'
              : undefined
          if (mentionUsers instanceof Map) {
            const profile = mentionUsers.get(lower)
            if (!profile) {
              return full
            }
            return `${prefix}${buildMentionPillHtml(lower, profile, ackState)}`
          }
          if (mentionUsers && !mentionUsers.has(lower)) {
            return full
          }
          return `${prefix}${buildMentionPillHtml(lower, undefined, ackState)}`
        },
      )
    })
    .join('')
}

/**
 * Produces a concise plain-text excerpt (max 140 chars) from comment Markdown for notifications & Atom feeds.
 *
 * @param markdown - Comment Markdown text
 * @returns Plain-text excerpt
 */
export function buildCommentExcerpt(markdown: string): string {
  const plain = stripBlockMarkdown(markdown)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > 140 ? `${plain.slice(0, 137)}...` : plain
}
