/**
 * @file Reusable User & Group Recipient Picker controller (`[data-recipient-picker="true"]`).
 *
 * Powers avatar user pills, group-to-member automatic selection/deselection,
 * "All Active Users" toggle, live selection counter, and optional hidden `<input>`
 * synchronization for standard HTML forms (Content Editor, Recipe Editor, etc.).
 */

/** User target item accepted by `RecipientPickerController.setTargets()`. */
export interface PickerUserTarget {
  id: number
  username: string
  displayName: string
  initials: string
  avatarUrl: string | null
}

/** Group target item accepted by `RecipientPickerController.setTargets()`. */
export interface PickerGroupTarget {
  id: number
  name: string
  activeMemberCount: number
  memberUsernames: string[]
}

/** Combined user + group targets payload. */
export interface PickerTargetsPayload {
  users: PickerUserTarget[]
  groups: PickerGroupTarget[]
}

/** Imperative controller returned by `initRecipientPicker()`. */
export interface RecipientPickerController {
  getSelectedUsernames: () => string[]
  isAllActiveSelected: () => boolean
  setTargets: (targets: PickerTargetsPayload, lockedUsernames?: string[]) => void
  setSelection: (usernames: string[], lockedUsernames?: string[]) => void
  reset: () => void
}

/**
 * Initializes a `.comment-confirmation-picker[data-recipient-picker="true"]` container.
 * Safe to call on server-rendered pills or dynamically populated pickers.
 *
 * @param rootEl - Root `.comment-confirmation-picker` element
 * @param options - Optional change callback
 * @returns `RecipientPickerController` instance
 */
export function initRecipientPicker(
  rootEl: HTMLElement,
  options?: {
    onChange?: (selectedUsernames: string[]) => void
  },
): RecipientPickerController {
  const countEl = rootEl.querySelector<HTMLElement>('[data-picker-count="true"]')
  const allBtn = rootEl.querySelector<HTMLButtonElement>('[data-picker-action="toggle-all"]')
  const groupsEl = rootEl.querySelector<HTMLElement>('[data-picker-groups="true"]')
  const usersEl = rootEl.querySelector<HTMLElement>('[data-picker-users="true"]')
  const inputsEl = rootEl.querySelector<HTMLElement>('[data-picker-inputs="true"]')

  const inputName = (rootEl.dataset.pickerInputName || '').trim()
  const autoEnableSelector = (rootEl.dataset.pickerAutoEnable || '').trim()
  const excludeAuthor = (rootEl.dataset.pickerExcludeAuthor || '').trim().toLowerCase()

  const selected = new Set<string>()
  const locked = new Set<string>()
  let allActiveSelected = false

  const getAllUsernames = (): string[] => {
    const btns = rootEl.querySelectorAll<HTMLButtonElement>('[data-picker-action="toggle-user"]')
    const list: string[] = []
    for (const btn of btns) {
      const uname = (btn.dataset.username || '').trim().toLowerCase()
      if (uname) {
        list.push(uname)
      }
    }
    return list
  }

  const getGroupMembers = (btn: HTMLButtonElement): string[] => {
    return (btn.dataset.members || '')
      .split(',')
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean)
  }

  const syncHiddenInputs = () => {
    if (!inputsEl || !inputName) {
      return
    }
    inputsEl.innerHTML = ''
    for (const uname of Array.from(selected).sort()) {
      const hidden = document.createElement('input')
      hidden.type = 'hidden'
      hidden.name = inputName
      hidden.value = uname
      inputsEl.appendChild(hidden)
    }
    if (autoEnableSelector) {
      const formScope = rootEl.closest('form') || document
      const toggleBox = formScope.querySelector<HTMLInputElement>(autoEnableSelector)
      if (toggleBox) {
        toggleBox.checked = selected.size > 0
      }
    }
  }

  const syncUi = () => {
    const allUsers = getAllUsernames()
    const nonAuthorUsers = excludeAuthor
      ? allUsers.filter((u) => u !== excludeAuthor)
      : allUsers
    const effectiveAllList = nonAuthorUsers.length > 0 ? nonAuthorUsers : allUsers
    allActiveSelected =
      effectiveAllList.length > 0 && effectiveAllList.every((u) => selected.has(u))

    if (allBtn) {
      allBtn.setAttribute('aria-pressed', String(allActiveSelected))
      allBtn.classList.toggle('is-active', allActiveSelected)
    }

    const userBtns = rootEl.querySelectorAll<HTMLButtonElement>('[data-picker-action="toggle-user"]')
    for (const ub of userBtns) {
      const uname = (ub.dataset.username || '').trim().toLowerCase()
      const isLocked = locked.has(uname)
      const isActive = isLocked || selected.has(uname)
      ub.classList.toggle('is-selected', isActive)
      ub.classList.toggle('is-locked', isLocked)
      ub.disabled = isLocked
      ub.setAttribute('aria-pressed', String(isActive))
    }

    const groupBtns = rootEl.querySelectorAll<HTMLButtonElement>(
      '[data-picker-action="toggle-group"]',
    )
    for (const gb of groupBtns) {
      const rawMembers = getGroupMembers(gb)
      const effectiveMembers = excludeAuthor
        ? rawMembers.filter((m) => m !== excludeAuthor)
        : rawMembers
      const checkMembers = effectiveMembers.length > 0 ? effectiveMembers : rawMembers
      const allInGroup = checkMembers.length > 0 && checkMembers.every((m) => selected.has(m))
      gb.classList.toggle('is-selected', allInGroup)
      gb.setAttribute('aria-pressed', String(allInGroup))
    }

    if (countEl) {
      const count = selected.size
      countEl.textContent = `${count} selected`
    }

    syncHiddenInputs()
    if (options?.onChange) {
      options.onChange(Array.from(selected).sort())
    }
  }

  const renderTargets = (targets: PickerTargetsPayload) => {
    if (groupsEl) {
      groupsEl.innerHTML = ''
      if (targets.groups.length > 0) {
        groupsEl.hidden = false
        for (const g of targets.groups) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'comment-picker-group-chip'
          btn.dataset.pickerAction = 'toggle-group'
          btn.dataset.groupId = String(g.id)
          btn.dataset.members = g.memberUsernames.join(',')
          btn.setAttribute('aria-pressed', 'false')
          btn.textContent = `${g.name} (${g.activeMemberCount})`
          groupsEl.appendChild(btn)
        }
      } else {
        groupsEl.hidden = true
      }
    }

    if (usersEl) {
      usersEl.innerHTML = ''
      for (const u of targets.users) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'user-pill comment-picker-user-pill'
        btn.dataset.pickerAction = 'toggle-user'
        btn.dataset.username = u.username
        btn.setAttribute('aria-pressed', 'false')

        if (u.avatarUrl) {
          const img = document.createElement('img')
          img.className = 'user-pill-avatar-img'
          img.src = u.avatarUrl
          img.alt = ''
          img.width = 22
          img.height = 22
          btn.appendChild(img)
        } else {
          const av = document.createElement('span')
          av.className = 'user-pill-avatar'
          av.setAttribute('aria-hidden', 'true')
          av.textContent = u.initials
          btn.appendChild(av)
        }

        const nameSpan = document.createElement('span')
        nameSpan.className = 'user-pill-name'
        nameSpan.textContent = u.displayName
        btn.appendChild(nameSpan)
        usersEl.appendChild(btn)
      }
    }
  }

  rootEl.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null
    const actionBtn = target?.closest<HTMLButtonElement>('[data-picker-action]')
    if (!actionBtn || !rootEl.contains(actionBtn)) {
      return
    }
    const action = actionBtn.dataset.pickerAction

    if (action === 'toggle-user') {
      const uname = (actionBtn.dataset.username || '').trim().toLowerCase()
      if (!uname || locked.has(uname)) {
        return
      }
      if (selected.has(uname)) {
        selected.delete(uname)
      } else {
        selected.add(uname)
      }
      syncUi()
      return
    }

    if (action === 'toggle-group') {
      const rawMembers = getGroupMembers(actionBtn)
      const effectiveMembers = excludeAuthor
        ? rawMembers.filter((m) => m !== excludeAuthor)
        : rawMembers
      const toggleMembers = effectiveMembers.length > 0 ? effectiveMembers : rawMembers
      const allSelected =
        toggleMembers.length > 0 && toggleMembers.every((m) => selected.has(m))
      if (allSelected) {
        for (const m of toggleMembers) {
          if (!locked.has(m)) {
            selected.delete(m)
          }
        }
      } else {
        for (const m of toggleMembers) {
          selected.add(m)
        }
      }
      syncUi()
      return
    }

    if (action === 'toggle-all') {
      const allUsers = getAllUsernames()
      const nonAuthorUsers = excludeAuthor
        ? allUsers.filter((u) => u !== excludeAuthor)
        : allUsers
      const toggleUsers = nonAuthorUsers.length > 0 ? nonAuthorUsers : allUsers
      if (allActiveSelected) {
        for (const u of allUsers) {
          if (!locked.has(u)) {
            selected.delete(u)
          }
        }
      } else {
        for (const u of toggleUsers) {
          selected.add(u)
        }
      }
      syncUi()
    }
  })

  // Initial sync for server-rendered pickers
  syncUi()

  return {
    getSelectedUsernames: () => Array.from(selected).sort(),
    isAllActiveSelected: () => allActiveSelected,
    setTargets: (targets: PickerTargetsPayload, lockedUsernames?: string[]) => {
      locked.clear()
      if (lockedUsernames) {
        for (const u of lockedUsernames) {
          const norm = u.trim().toLowerCase()
          if (norm) {
            locked.add(norm)
            selected.add(norm)
          }
        }
      }
      renderTargets(targets)
      syncUi()
    },
    setSelection: (usernames: string[], lockedUsernames?: string[]) => {
      selected.clear()
      locked.clear()
      for (const u of usernames) {
        const norm = u.trim().toLowerCase()
        if (norm) {
          selected.add(norm)
        }
      }
      if (lockedUsernames) {
        for (const u of lockedUsernames) {
          const norm = u.trim().toLowerCase()
          if (norm) {
            locked.add(norm)
            selected.add(norm)
          }
        }
      }
      syncUi()
    },
    reset: () => {
      selected.clear()
      locked.clear()
      syncUi()
    },
  }
}

/**
 * Wires inline "Publish with Confirmation" / "Save with Confirmation" drawers
 * (`[data-confirm-drawer="true"]`) to their trigger buttons and nested recipient pickers.
 */
function initConfirmDrawers(): void {
  const drawers = document.querySelectorAll<HTMLElement>('[data-confirm-drawer="true"]')
  for (const drawer of drawers) {
    if (drawer.dataset.drawerInitialized === '1') {
      continue
    }
    drawer.dataset.drawerInitialized = '1'

    const form = drawer.closest('form')
    const enabledInput = drawer.querySelector<HTMLInputElement>('[data-confirm-enabled-input="true"]')
    const submitBtn = drawer.querySelector<HTMLButtonElement>('[data-confirm-submit-btn="true"]')
    const hintEl = drawer.querySelector<HTMLElement>('[data-confirm-drawer-hint="true"]')
    const pickerEl = drawer.querySelector<HTMLElement>('[data-recipient-picker="true"]')

    const triggerBtns = (form || document).querySelectorAll<HTMLButtonElement>(
      '[data-action="toggle-confirm-drawer"]',
    )
    const closeBtns = drawer.querySelectorAll<HTMLButtonElement>(
      '[data-action="close-confirm-drawer"]',
    )

    const actionBar = form?.querySelector<HTMLElement>('.cms-editor-actions, .workflow-actions')

    const setOpen = (open: boolean) => {
      drawer.hidden = !open
      for (const btn of triggerBtns) {
        btn.setAttribute('aria-expanded', String(open))
        btn.classList.toggle('is-active', open)
      }
      if (actionBar) {
        actionBar.classList.toggle('is-confirm-drawer-open', open)
        const controls = actionBar.querySelectorAll<HTMLElement>('button, a')
        for (const ctrl of controls) {
          if (ctrl.dataset.action === 'toggle-confirm-drawer') {
            continue
          }
          if (ctrl instanceof HTMLButtonElement) {
            ctrl.disabled = open
          } else if (ctrl instanceof HTMLAnchorElement) {
            if (open) {
              ctrl.setAttribute('aria-disabled', 'true')
              ctrl.setAttribute('tabindex', '-1')
            } else {
              ctrl.removeAttribute('aria-disabled')
              ctrl.removeAttribute('tabindex')
            }
          }
        }
      }
      if (!open && enabledInput) {
        enabledInput.value = '0'
      }
      if (open && typeof drawer.scrollIntoView === 'function') {
        drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
    }

    const syncSubmitState = (selected: string[]) => {
      const ready = selected.length > 0
      if (submitBtn) {
        submitBtn.disabled = !ready
      }
      if (hintEl) {
        hintEl.textContent = ready
          ? `${selected.length === 1 ? '1 person' : `${selected.length} people`} will be notified to confirm once published.`
          : 'Select at least one user, group, or "All Active Users" to continue.'
      }
    }

    if (pickerEl) {
      pickerEl.dataset.pickerInitialized = '1'
      initRecipientPicker(pickerEl, { onChange: syncSubmitState })
    }

    for (const btn of triggerBtns) {
      btn.addEventListener('click', () => {
        setOpen(Boolean(drawer.hidden))
      })
    }

    for (const btn of closeBtns) {
      btn.addEventListener('click', () => {
        setOpen(false)
      })
    }

    if (submitBtn && enabledInput) {
      submitBtn.addEventListener('click', () => {
        enabledInput.value = '1'
      })
    }

    // Ensure clicking any other form submit button (e.g. Save Draft or plain Publish)
    // does not accidentally trigger confirmation on save.
    if (form && enabledInput) {
      form.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null
        const clickedSubmit = target?.closest<HTMLButtonElement>('button[type="submit"]')
        if (clickedSubmit && clickedSubmit !== submitBtn) {
          enabledInput.value = '0'
        }
      })
    }
  }
}

/**
 * Auto-initializes all standalone `[data-recipient-picker="true"]` elements on the page.
 */
function initAllRecipientPickers(): void {
  initConfirmDrawers()
  const nodes = document.querySelectorAll<HTMLElement>('[data-recipient-picker="true"]')
  for (const el of nodes) {
    if (el.dataset.pickerInitialized === '1') {
      continue
    }
    el.dataset.pickerInitialized = '1'
    initRecipientPicker(el)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllRecipientPickers)
  } else {
    initAllRecipientPickers()
  }
}
