/**
 * @file Standalone schema-driven edit widget for `[data-scale-presets-editor="true"]`.
 * Replaces raw comma-separated `defaultScales` text inputs with an interactive chip builder:
 * - Quick-add common multipliers (`0.5×`, `1×`, `1.5×`, `2×`, `3×`, `4×`, `8×`) or custom values
 * - Marks chip #1 with a `Default` badge (first value becomes the recipe's opening scale)
 * - Supports one-click "Make Default" (moves to #1) and removal
 * - Syncs continuously into the underlying hidden `<input name="defaultScales">`
 */

function parseScaleList(raw: string): number[] {
  const seen = new Set<number>()
  const result: number[] = []
  for (const part of raw.split(',')) {
    const val = Number(part.trim())
    if (Number.isFinite(val) && val > 0 && val <= 50 && !seen.has(val)) {
      seen.add(val)
      result.push(val)
    }
  }
  return result
}

function formatScaleList(values: number[]): string {
  return values.map((n) => (Number.isInteger(n) ? n.toFixed(1) : String(n))).join(', ')
}

/**
 * Mounts an independent interactive scale-preset chip builder on a `.scale-presets-editor` root.
 */
function mountScalePresetsEditor(root: HTMLElement): void {
  const hiddenInput = root.querySelector<HTMLInputElement>('input.scale-presets-hidden')
  const chipsContainer = root.querySelector<HTMLElement>('.scale-presets-chips')
  const customInput = root.querySelector<HTMLInputElement>('input.scale-custom-input')
  const addBtn = root.querySelector<HTMLButtonElement>('[data-action="add-custom-scale"]')
  const quickBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-quick-scale]'))

  if (!hiddenInput || !chipsContainer) {
    return
  }

  const isReadonly = root.dataset.readonly === 'true'
  let scales = parseScaleList(hiddenInput.value || '')

  const sync = () => {
    hiddenInput.value = formatScaleList(scales)
    hiddenInput.dispatchEvent(new Event('input', { bubbles: true }))
  }

  const addScale = (rawVal: number) => {
    const rounded = Number(rawVal.toFixed(2))
    if (!Number.isFinite(rounded) || rounded <= 0 || rounded > 50) {
      return
    }
    if (!scales.includes(rounded)) {
      scales.push(rounded)
      sync()
      render()
    }
  }

  const render = () => {
    chipsContainer.innerHTML = ''

    if (scales.length === 0) {
      const empty = document.createElement('span')
      empty.className = 'scale-presets-empty'
      empty.textContent = 'Using standard presets (0.5×, 1×, 1.5×, 2×, 3×)'
      chipsContainer.appendChild(empty)
    } else {
      scales.forEach((val, idx) => {
        const chip = document.createElement('span')
        chip.className = idx === 0
          ? `chip scale-preset-chip is-default${isReadonly ? '' : ' is-removable'}`
          : `chip scale-preset-chip${isReadonly ? '' : ' is-removable'}`

        const label = document.createElement('span')
        label.className = 'chip-label scale-preset-val'
        label.textContent = `${val}×`
        chip.appendChild(label)

        if (idx === 0) {
          const badge = document.createElement('span')
          badge.className = 'scale-default-tag'
          badge.textContent = 'Default'
          chip.appendChild(badge)
        } else if (!isReadonly) {
          const promoteBtn = document.createElement('button')
          promoteBtn.type = 'button'
          promoteBtn.className = 'scale-chip-btn'
          promoteBtn.title = `Make ${val}× the default scale`
          promoteBtn.setAttribute('aria-label', `Make ${val}× default`)
          promoteBtn.textContent = '★'
          promoteBtn.addEventListener('click', () => {
            scales = [val, ...scales.filter((v) => v !== val)]
            sync()
            render()
          })
          chip.appendChild(promoteBtn)
        }

        if (!isReadonly) {
          const removeBtn = document.createElement('button')
          removeBtn.type = 'button'
          removeBtn.className = 'chip-remove'
          removeBtn.title = `Remove ${val}×`
          removeBtn.setAttribute('aria-label', `Remove ${val}× scale`)
          removeBtn.textContent = '×'
          removeBtn.addEventListener('click', () => {
            scales = scales.filter((v) => v !== val)
            sync()
            render()
          })
          chip.appendChild(removeBtn)
        }

        chipsContainer.appendChild(chip)
      })
    }

    // Highlight already-selected quick-add buttons
    for (const btn of quickBtns) {
      const mult = Number(btn.dataset.quickScale)
      const isSelected = scales.includes(mult)
      btn.disabled = isSelected
      btn.classList.toggle('is-selected', isSelected)
    }
  }

  if (!isReadonly) {
    for (const btn of quickBtns) {
      btn.addEventListener('click', () => {
        addScale(Number(btn.dataset.quickScale))
      })
    }

    const handleCustomAdd = () => {
      if (!customInput) {
        return
      }
      const val = Number(customInput.value)
      if (Number.isFinite(val) && val > 0 && val <= 50) {
        addScale(val)
        customInput.value = ''
      }
    }

    addBtn?.addEventListener('click', handleCustomAdd)
    customInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        handleCustomAdd()
      }
    })
  }

  render()
}

function initAllScalePresetEditors(): void {
  const editors = document.querySelectorAll<HTMLElement>('[data-scale-presets-editor="true"]')
  for (const editor of editors) {
    mountScalePresetsEditor(editor)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllScalePresetEditors)
  } else {
    initAllScalePresetEditors()
  }
}
