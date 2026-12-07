/**
 * @file Standalone browser controller for `[data-scaling-widget="true"]` components.
 * Handles collapsible expand/collapse animation, bidirectional `Scale ↔ Portions` live sync,
 * and debounced/immediate `?scale=` navigation.
 * (`− / +` stepper clicks are handled by the standalone `number-stepper.ts` component.)
 */

const OPEN_STATE_KEY = 'rs_scaling_open_path'

function navigateWithScale(scale: number): void {
  try {
    window.sessionStorage.setItem(OPEN_STATE_KEY, window.location.pathname)
  } catch {
    // Ignore storage errors
  }
  const url = new URL(window.location.href)
  url.searchParams.set('scale', String(scale))
  window.location.href = url.toString()
}

/**
 * Mounts collapsible drawer & interactive scaling behavior on a single `.scaling-widget` element.
 */
function mountScalingWidget(root: HTMLElement): void {
  const toggleBtn = root.querySelector<HTMLButtonElement>('[data-scaling-toggle="true"]')
  const toggleText = root.querySelector<HTMLElement>('.scaling-toggle-text')
  const bodyInner = root.querySelector<HTMLElement>('.scaling-body-inner')
  const scaleInput = root.querySelector<HTMLInputElement>('#custom-scale-input')
  const portionsInput = root.querySelector<HTMLInputElement>('#target-portions-input')

  const setExpanded = (open: boolean) => {
    root.classList.toggle('is-open', open)
    toggleBtn?.setAttribute('aria-expanded', String(open))
    if (toggleText) {
      toggleText.textContent = open ? 'Done' : 'Adjust'
    }
    if (bodyInner) {
      if (open) {
        bodyInner.removeAttribute('inert')
      } else {
        bodyInner.setAttribute('inert', '')
      }
    }
  }

  // Keep panel open across `?scale=` reloads on the same recipe, otherwise start collapsed
  try {
    const remembered = window.sessionStorage.getItem(OPEN_STATE_KEY)
    if (remembered === window.location.pathname) {
      setExpanded(true)
      window.sessionStorage.removeItem(OPEN_STATE_KEY)
    }
  } catch {
    // Ignore storage errors
  }

  toggleBtn?.addEventListener('click', () => {
    const isOpen = root.classList.contains('is-open')
    setExpanded(!isOpen)
  })

  // Remember open state when clicking preset or reset links inside the panel
  const navLinks = root.querySelectorAll<HTMLAnchorElement>('.scaling-seg-btn, .scaling-reset-link')
  for (const link of navLinks) {
    link.addEventListener('click', () => {
      try {
        window.sessionStorage.setItem(OPEN_STATE_KEY, window.location.pathname)
      } catch {
        // Ignore storage errors
      }
    })
  }

  if (!scaleInput) {
    return
  }

  let scaleTimer: ReturnType<typeof setTimeout> | null = null
  const basePortions = Number(root.dataset.basePortions || scaleInput.dataset.basePortions) || 1
  const currentScale = Number(root.dataset.currentScale || scaleInput.dataset.currentScale) || 1

  const applyScaleIfChanged = (nextScale: number) => {
    const rounded = Number(nextScale.toFixed(2))
    if (Number.isFinite(rounded) && rounded > 0 && rounded <= 50 && rounded !== currentScale) {
      navigateWithScale(rounded)
    }
  }

  const syncFromScale = (immediate: boolean) => {
    if (scaleTimer) {
      clearTimeout(scaleTimer)
    }
    const val = Number(scaleInput.value)
    if (portionsInput && Number.isFinite(val) && val > 0) {
      portionsInput.value = String(Number((basePortions * val).toFixed(2)))
    }
    if (immediate) {
      applyScaleIfChanged(val)
    } else {
      scaleTimer = setTimeout(() => applyScaleIfChanged(Number(scaleInput.value)), 500)
    }
  }

  const syncFromPortions = (immediate: boolean) => {
    if (!portionsInput) {
      return
    }
    if (scaleTimer) {
      clearTimeout(scaleTimer)
    }
    const targetPortions = Number(portionsInput.value)
    if (Number.isFinite(targetPortions) && targetPortions > 0) {
      const derivedScale = Number((targetPortions / basePortions).toFixed(2))
      scaleInput.value = String(derivedScale)
      if (immediate) {
        applyScaleIfChanged(derivedScale)
      } else {
        scaleTimer = setTimeout(() => applyScaleIfChanged(derivedScale), 500)
      }
    }
  }

  scaleInput.addEventListener('change', () => syncFromScale(true))
  scaleInput.addEventListener('input', () => syncFromScale(false))

  if (portionsInput) {
    portionsInput.addEventListener('change', () => syncFromPortions(true))
    portionsInput.addEventListener('input', () => syncFromPortions(false))
  }
}

function initAllScalingWidgets(): void {
  const widgets = document.querySelectorAll<HTMLElement>('[data-scaling-widget="true"]')
  for (const widget of widgets) {
    mountScalingWidget(widget)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllScalingWidgets)
  } else {
    initAllScalingWidgets()
  }
}
