/**
 * @file Multi-instance schema-driven Tiptap WYSIWYG Markdown editor.
 *
 * Progressively enhances every `[data-tiptap-editor="true"]` container on the page:
 * - Reads and saves clean standard Markdown via `@tiptap/markdown`
 * - Guarantees `*...*` asterisks for italics (preserving RecipeMD scaling)
 * - Supports per-field toolbar presets (`ingredients`, `standard`, `rich`)
 * - Supports GFM tables (`TableKit`), code fences, and `[!NOTE]` callouts
 * - Syncs continuously into the underlying `<textarea>` so native submit & `client-validation.ts` work
 */

import { Editor } from '@tiptap/core'
import Italic from '@tiptap/extension-italic'
import { TableKit } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { buildClientUrl } from './core'

interface TiptapWidgetConfig {
  preset?: 'ingredients' | 'standard' | 'rich' | 'comment'
  italicLabel?: string
  enableScalableAmount?: boolean
  enableTables?: boolean
  enableCodeFence?: boolean
  enableCallouts?: boolean
}

interface MentionableUser {
  username: string
  displayName: string
}

const editorRegistry = new WeakMap<HTMLElement, Editor>()
let mentionUsersCache: MentionableUser[] | null = null
let mentionUsersPromise: Promise<MentionableUser[]> | null = null

/**
 * Fetches and caches active users eligible for `@mention` autocomplete in comment editors.
 *
 * @returns Promise resolving to active mentionable users
 */
async function loadMentionableUsers(): Promise<MentionableUser[]> {
  if (mentionUsersCache) {
    return mentionUsersCache
  }
  if (!mentionUsersPromise) {
    mentionUsersPromise = fetch(buildClientUrl('/api/comments/mentionable-users'), {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
      .then((res) => (res.ok ? res.json() : { users: [] }))
      .then((data: { users?: MentionableUser[] }) => {
        mentionUsersCache = Array.isArray(data.users) ? data.users : []
        return mentionUsersCache
      })
      .catch(() => {
        mentionUsersPromise = null
        return []
      })
  }
  return mentionUsersPromise
}

interface ToolbarButtonDef {
  type?: 'button' | 'divider'
  label: string
  /** Optional visible text shown next to icon (e.g. "Scalable Amount") */
  showText?: boolean
  iconSvg?: string
  title: string
  isActive?: (editor: Editor) => boolean
  run?: (editor: Editor) => void
}

const ICONS = {
  bold: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/></svg>',
  italic: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="4" x2="10" y2="4"/><line x1="14" y1="20" x2="5" y2="20"/><line x1="15" y1="4" x2="9" y2="20"/></svg>',
  strike: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" y1="12" x2="20" y2="12"/></svg>',
  link: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  scale: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18"/><path d="M5 7h14"/><path d="M5 7l-2 7a3 3 0 0 0 6 0L7 7"/><path d="M19 7l-2 7a3 3 0 0 0 6 0l-2-7"/></svg>',
  bulletList: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1.2" fill="currentColor"/><circle cx="4" cy="12" r="1.2" fill="currentColor"/><circle cx="4" cy="18" r="1.2" fill="currentColor"/></svg>',
  orderedList: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/></svg>',
  heading: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"/><path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2"/></svg>',
  note: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  code: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
  table: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/></svg>',
  undo: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>',
  redo: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/></svg>',
}

const DIVIDER: ToolbarButtonDef = { type: 'divider', label: '', title: '' }

/**
 * Dual-mode Italic extension distinguishing regular `_italics_` (`scalable: false`)
 * from RecipeMD `*scalable amounts*` (`scalable: true`) across Markdown round-trips.
 *
 * Keyboard shortcuts:
 * - `Mod+Shift+M`: toggle `*scalable amount*`
 * - `Mod+I`: toggle `_italics_` (or `*scalable amount*` when `defaultScalable: true`)
 */
const DualItalic = Italic.extend<{ defaultScalable: boolean }>({
  addOptions() {
    return {
      ...this.parent?.(),
      defaultScalable: false,
    }
  },
  addAttributes() {
    return {
      scalable: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-scalable') === 'true',
        renderHTML: (attrs) => (attrs.scalable ? { 'data-scalable': 'true' } : {}),
      },
    }
  },
  addKeyboardShortcuts() {
    return {
      'Mod-i': () => {
        toggleItalicVariant(this.editor, this.options.defaultScalable)
        return true
      },
      'Mod-I': () => {
        toggleItalicVariant(this.editor, this.options.defaultScalable)
        return true
      },
      'Mod-Shift-m': () => {
        toggleItalicVariant(this.editor, true)
        return true
      },
      'Mod-Shift-M': () => {
        toggleItalicVariant(this.editor, true)
        return true
      },
    }
  },
  parseMarkdown(token, helpers) {
    const isAsterisk = typeof token.raw === 'string' && token.raw.startsWith('*')
    return helpers.applyMark(this.name, helpers.parseInline(token.tokens || []), {
      scalable: isAsterisk,
    })
  },
  renderMarkdown(node, helpers) {
    const content = helpers.renderChildren(node.content ?? [])
    return node.attrs?.scalable ? `*${content}*` : `_${content}_`
  },
})

/**
 * Toggles either regular `_italics_` (`scalable = false`) or `*scalable amounts*` (`scalable = true`).
 * Switching between the two replaces the attribute in a single click.
 */
function toggleItalicVariant(editor: Editor, scalable: boolean): void {
  if (editor.isActive('italic', { scalable })) {
    editor.chain().focus().unsetItalic().run()
  } else {
    editor.chain().focus().setMark('italic', { scalable }).run()
  }
}

/**
 * Builds the toolbar button list in a consistent canonical group order across all presets:
 * 1. Headings
 * 2. Formats (Bold, Italic, Scalable Amount)
 * 3. Lists (Bullet, Numbered)
 * 4. Code fence (and opt-in Callout / Table)
 * 5. History (Undo, Redo)
 */
function buildToolbarButtons(config: TiptapWidgetConfig): ToolbarButtonDef[] {
  const preset = config.preset || 'standard'
  const italicLabel = config.italicLabel || 'Italic'
  const groups: ToolbarButtonDef[][] = []

  // Inline-only compact comment preset: Bold, Italic, Strikethrough, Inline Code, Link | Undo, Redo
  if (preset === 'comment') {
    groups.push([
      {
        label: 'Bold',
        iconSvg: ICONS.bold,
        title: 'Bold (Ctrl+B)',
        isActive: (e) => e.isActive('bold'),
        run: (e) => e.chain().focus().toggleBold().run(),
      },
      {
        label: 'Italic',
        iconSvg: ICONS.italic,
        title: 'Italic (Ctrl+I)',
        isActive: (e) => e.isActive('italic', { scalable: false }),
        run: (e) => toggleItalicVariant(e, false),
      },
      {
        label: 'Strikethrough',
        iconSvg: ICONS.strike,
        title: 'Strikethrough',
        isActive: (e) => e.isActive('strike'),
        run: (e) => e.chain().focus().toggleStrike().run(),
      },
      {
        label: 'Inline Code',
        iconSvg: ICONS.code,
        title: 'Inline code',
        isActive: (e) => e.isActive('code'),
        run: (e) => e.chain().focus().toggleCode().run(),
      },
      {
        label: 'Link',
        iconSvg: ICONS.link,
        title: 'Insert or remove link',
        isActive: (e) => e.isActive('link'),
        run: (e) => {
          if (e.isActive('link')) {
            e.chain().focus().unsetLink().run()
            return
          }
          const rawUrl = window.prompt('Enter URL (https://, http://, or mailto:):', 'https://')
          if (!rawUrl) {
            return
          }
          const trimmed = rawUrl.trim()
          if (!/^(https?:\/\/|mailto:)/i.test(trimmed)) {
            return
          }
          e.chain().focus().setLink({ href: trimmed }).run()
        },
      },
    ])
    groups.push([
      {
        label: 'Undo',
        iconSvg: ICONS.undo,
        title: 'Undo (Ctrl+Z)',
        run: (e) => e.chain().focus().undo().run(),
      },
      {
        label: 'Redo',
        iconSvg: ICONS.redo,
        title: 'Redo (Ctrl+Y)',
        run: (e) => e.chain().focus().redo().run(),
      },
    ])

    const commentButtons: ToolbarButtonDef[] = []
    for (let i = 0; i < groups.length; i++) {
      if (i > 0) {
        commentButtons.push(DIVIDER)
      }
      commentButtons.push(...groups[i])
    }
    return commentButtons
  }

  // 1. Headings
  if (preset === 'ingredients' || preset === 'rich') {
    groups.push([
      {
        label: preset === 'ingredients' ? 'Group' : 'H3',
        iconSvg: ICONS.heading,
        title: preset === 'ingredients' ? 'Ingredient group heading (H3)' : 'Subheading (H3)',
        isActive: (e) => e.isActive('heading', { level: 3 }),
        run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
      },
    ])
  }

  // 2. Formats: Bold, Italic, Scalable Amount
  const formatGroup: ToolbarButtonDef[] = [
    {
      label: 'Bold',
      iconSvg: ICONS.bold,
      title: 'Bold (Ctrl+B)',
      isActive: (e) => e.isActive('bold'),
      run: (e) => e.chain().focus().toggleBold().run(),
    },
  ]

  if (preset !== 'ingredients') {
    formatGroup.push({
      label: italicLabel,
      iconSvg: ICONS.italic,
      title: `${italicLabel} (Ctrl+I)`,
      isActive: (e) => e.isActive('italic', { scalable: false }),
      run: (e) => toggleItalicVariant(e, false),
    })
  }

  if (preset === 'ingredients' || config.enableScalableAmount === true) {
    const scaleLabel = preset === 'ingredients' ? italicLabel : 'Scalable Amount'
    formatGroup.push({
      label: scaleLabel,
      showText: true,
      iconSvg: ICONS.scale,
      title: `${scaleLabel} (Ctrl+Shift+M)`,
      isActive: (e) => e.isActive('italic', { scalable: true }),
      run: (e) => toggleItalicVariant(e, true),
    })
  }

  groups.push(formatGroup)

  // 3. Lists: Bullet, Numbered
  const listGroup: ToolbarButtonDef[] = [
    {
      label: '• List',
      iconSvg: ICONS.bulletList,
      title: 'Bullet list',
      isActive: (e) => e.isActive('bulletList'),
      run: (e) => e.chain().focus().toggleBulletList().run(),
    },
  ]

  if (preset !== 'ingredients') {
    listGroup.push({
      label: '1. List',
      iconSvg: ICONS.orderedList,
      title: 'Numbered list',
      isActive: (e) => e.isActive('orderedList'),
      run: (e) => e.chain().focus().toggleOrderedList().run(),
    })
  }

  groups.push(listGroup)

  // 4. Code fence (and opt-in Callout / Table for future rich content types)
  if (preset === 'rich') {
    const blockGroup: ToolbarButtonDef[] = []

    if (config.enableCodeFence !== false) {
      blockGroup.push({
        label: 'Code',
        iconSvg: ICONS.code,
        title: 'Code block',
        isActive: (e) => e.isActive('codeBlock'),
        run: (e) => e.chain().focus().toggleCodeBlock().run(),
      })
    }

    if (config.enableCallouts === true) {
      blockGroup.push({
        label: 'Note',
        iconSvg: ICONS.note,
        title: 'Insert callout note',
        isActive: (e) => e.isActive('blockquote'),
        run: (e) => {
          if (e.isActive('blockquote')) {
            e.chain().focus().toggleBlockquote().run()
          } else {
            e.chain()
              .focus()
              .insertContent({
                type: 'blockquote',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: '[!NOTE] ' }],
                  },
                ],
              })
              .run()
          }
        },
      })
    }

    if (config.enableTables === true) {
      blockGroup.push({
        label: 'Table',
        iconSvg: ICONS.table,
        title: 'Insert 2x2 table (click again to add row)',
        isActive: (e) => e.isActive('table'),
        run: (e) => {
          if (e.isActive('table')) {
            e.chain().focus().addRowAfter().run()
          } else {
            e.chain().focus().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run()
          }
        },
      })
    }

    if (blockGroup.length > 0) {
      groups.push(blockGroup)
    }
  }

  // 5. History: Undo, Redo
  groups.push([
    {
      label: 'Undo',
      iconSvg: ICONS.undo,
      title: 'Undo (Ctrl+Z)',
      run: (e) => e.chain().focus().undo().run(),
    },
    {
      label: 'Redo',
      iconSvg: ICONS.redo,
      title: 'Redo (Ctrl+Y)',
      run: (e) => e.chain().focus().redo().run(),
    },
  ])

  const buttons: ToolbarButtonDef[] = []
  for (let i = 0; i < groups.length; i++) {
    if (i > 0) {
      buttons.push(DIVIDER)
    }
    buttons.push(...groups[i])
  }

  return buttons
}

/**
 * Attaches an accessible `@mention` autocomplete popover to a `comment`-preset Tiptap shell.
 *
 * @param shell - Outer `.tiptap-shell` container
 * @param editor - Active Tiptap Editor instance
 */
function attachMentionAutocomplete(shell: HTMLElement, editor: Editor): void {
  const popover = document.createElement('div')
  popover.className = 'mention-popover'
  popover.setAttribute('role', 'listbox')
  popover.setAttribute('aria-label', 'Mention a teammate')
  popover.hidden = true
  shell.appendChild(popover)

  let matches: MentionableUser[] = []
  let activeIndex = 0
  let matchRange: { from: number; to: number } | null = null

  const closePopover = () => {
    popover.hidden = true
    popover.innerHTML = ''
    matches = []
    activeIndex = 0
    matchRange = null
  }

  const applyMention = (username: string) => {
    if (!matchRange) {
      return
    }
    editor
      .chain()
      .focus()
      .insertContentAt(matchRange, `@${username} `)
      .run()
    closePopover()
  }

  const renderMatches = () => {
    popover.innerHTML = ''
    if (matches.length === 0) {
      popover.hidden = true
      return
    }
    matches.forEach((u, idx) => {
      const opt = document.createElement('button')
      opt.type = 'button'
      opt.className = idx === activeIndex ? 'mention-option is-active' : 'mention-option'
      opt.setAttribute('role', 'option')
      opt.setAttribute('aria-selected', String(idx === activeIndex))
      const handleSpan = document.createElement('strong')
      handleSpan.textContent = `@${u.username}`
      const nameSpan = document.createElement('span')
      nameSpan.textContent = u.displayName && u.displayName !== u.username ? ` · ${u.displayName}` : ''
      opt.appendChild(handleSpan)
      opt.appendChild(nameSpan)
      opt.addEventListener('mousedown', (e) => {
        e.preventDefault()
        applyMention(u.username)
      })
      popover.appendChild(opt)
    })
    popover.hidden = false
  }

  const checkTrigger = async () => {
    const { selection } = editor.state
    if (!selection.empty) {
      closePopover()
      return
    }
    const { $from } = selection
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
    const hit = /(?:^|\s)@([a-zA-Z0-9._-]{0,30})$/.exec(textBefore)
    if (!hit) {
      closePopover()
      return
    }
    const query = (hit[1] ?? '').toLowerCase()
    const tokenLength = query.length + 1
    matchRange = {
      from: selection.from - tokenLength,
      to: selection.from,
    }
    const users = await loadMentionableUsers()
    matches = users
      .filter(
        (u) =>
          u.username.toLowerCase().includes(query) ||
          u.displayName.toLowerCase().includes(query),
      )
      .slice(0, 6)
    activeIndex = 0
    renderMatches()
  }

  editor.on('update', () => {
    void checkTrigger()
  })
  editor.on('selectionUpdate', () => {
    void checkTrigger()
  })
  editor.on('blur', () => {
    window.setTimeout(closePopover, 120)
  })

  shell.addEventListener(
    'keydown',
    (event) => {
      if (popover.hidden || matches.length === 0) {
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        activeIndex = (activeIndex + 1) % matches.length
        renderMatches()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        activeIndex = (activeIndex - 1 + matches.length) % matches.length
        renderMatches()
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const selected = matches[activeIndex]
        if (selected) {
          applyMention(selected.username)
        }
      } else if (event.key === 'Escape') {
        event.preventDefault()
        closePopover()
      }
    },
    true,
  )
}

/**
 * Returns the mounted Tiptap Editor instance associated with a `.tiptap-shell` container.
 *
 * @param shell - Container element
 * @returns Mounted Editor instance or null
 */
export function getTiptapEditor(shell: HTMLElement): Editor | null {
  return editorRegistry.get(shell) ?? null
}

/**
 * Clears both the Tiptap editor content and its backing `<textarea>` for a given shell.
 *
 * @param shell - Container element
 */
export function clearTiptapEditor(shell: HTMLElement): void {
  const editor = editorRegistry.get(shell)
  if (editor) {
    editor.commands.clearContent(true)
  }
  const textarea = shell.querySelector<HTMLTextAreaElement>('textarea.tiptap-source')
  if (textarea) {
    textarea.value = ''
  }
}

/**
 * Mounts an independent Tiptap Editor instance on a `.tiptap-shell` container.
 *
 * @param shell - Container element holding `.tiptap-toolbar`, `.tiptap-surface`, and `textarea.tiptap-source`
 * @returns Mounted Editor instance or null if already mounted or invalid
 */
export function mountTiptapShell(shell: HTMLElement): Editor | null {
  if (shell.classList.contains('is-mounted')) {
    return editorRegistry.get(shell) ?? null
  }
  const textarea = shell.querySelector<HTMLTextAreaElement>('textarea.tiptap-source')
  const surface = shell.querySelector<HTMLElement>('.tiptap-surface')
  const toolbar = shell.querySelector<HTMLElement>('.tiptap-toolbar')
  if (!textarea || !surface) {
    return null
  }

  const fieldId = shell.dataset.fieldId || textarea.id
  const isReadonly = shell.dataset.readonly === 'true' || textarea.readOnly
  let config: TiptapWidgetConfig = {}
  try {
    config = JSON.parse(shell.dataset.tiptapConfig || '{}') as TiptapWidgetConfig
  } catch {
    config = {}
  }

  const isComment = config.preset === 'comment'
  const includeTables = config.preset === 'rich' && config.enableTables === true

  const extensions = [
    StarterKit.configure(
      isComment
        ? {
            italic: false,
            heading: false,
            blockquote: false,
            bulletList: false,
            orderedList: false,
            codeBlock: false,
            horizontalRule: false,
          }
        : {
            italic: false,
            heading: { levels: [3, 4, 5, 6] },
            codeBlock: config.preset === 'rich' && config.enableCodeFence !== false ? {} : false,
          },
    ),
    DualItalic.configure({
      defaultScalable: config.preset === 'ingredients',
    }),
    Markdown,
    ...(includeTables ? [TableKit] : []),
  ]

  const describedBy = textarea.getAttribute('aria-describedby') || ''
  const editor = new Editor({
    element: surface,
    editable: !isReadonly,
    extensions,
    contentType: 'markdown',
    content: textarea.value || '',
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': `${fieldId}_label`,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
      },
    },
    onUpdate: ({ editor: activeEditor }) => {
      const md = activeEditor.getMarkdown()
      textarea.value = md
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    },
    onBlur: () => {
      textarea.dispatchEvent(new Event('blur', { bubbles: true }))
    },
  })

  editorRegistry.set(shell, editor)

  if (isComment && !isReadonly) {
    attachMentionAutocomplete(shell, editor)
  }

  // Render accessible toolbar buttons and sync aria-pressed on selection changes
  if (toolbar && !isReadonly) {
    const buttonDefs = buildToolbarButtons(config)
    const renderedButtons: Array<{ el: HTMLButtonElement; def: ToolbarButtonDef }> = []

    for (const def of buttonDefs) {
      if (def.type === 'divider') {
        const sep = document.createElement('span')
        sep.className = 'tiptap-divider'
        sep.setAttribute('aria-hidden', 'true')
        toolbar.appendChild(sep)
        continue
      }

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = def.showText ? 'tiptap-btn tiptap-btn-pill' : 'tiptap-btn'
      btn.title = def.title
      btn.setAttribute('aria-label', def.label)
      if (def.iconSvg) {
        btn.innerHTML = def.showText
          ? `${def.iconSvg}<span>${def.label}</span>`
          : def.iconSvg
      } else {
        btn.textContent = def.label
      }
      if (def.isActive) {
        btn.setAttribute('aria-pressed', 'false')
      }
      btn.addEventListener('mousedown', (e) => {
        // Prevent toolbar buttons from stealing focus/selection from ProseMirror
        e.preventDefault()
      })
      btn.addEventListener('click', () => {
        def.run?.(editor)
        updateToolbarState()
      })
      toolbar.appendChild(btn)
      renderedButtons.push({ el: btn, def })
    }

    const updateToolbarState = () => {
      for (const { el, def } of renderedButtons) {
        if (def.isActive) {
          el.setAttribute('aria-pressed', String(def.isActive(editor)))
        }
      }
    }

    editor.on('selectionUpdate', updateToolbarState)
    editor.on('transaction', updateToolbarState)
    updateToolbarState()
  }

  // Mirror aria-invalid from client-validation.ts onto the visible editor shell
  const invalidObserver = new MutationObserver(() => {
    const isInvalid = textarea.getAttribute('aria-invalid') === 'true'
    shell.classList.toggle('is-invalid', isInvalid)
    const pm = surface.querySelector<HTMLElement>('.ProseMirror')
    if (pm) {
      if (isInvalid) {
        pm.setAttribute('aria-invalid', 'true')
      } else {
        pm.removeAttribute('aria-invalid')
      }
    }
  })
  invalidObserver.observe(textarea, { attributes: true, attributeFilter: ['aria-invalid'] })

  textarea.hidden = true
  shell.classList.add('is-mounted')
  return editor
}

function initAllTiptapEditors(): void {
  const shells = document.querySelectorAll<HTMLElement>('[data-tiptap-editor="true"]')
  for (const shell of shells) {
    mountTiptapShell(shell)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllTiptapEditors)
  } else {
    initAllTiptapEditors()
  }
}
