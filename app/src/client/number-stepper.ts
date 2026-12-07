/**
 * @file Standalone reusable `[data-number-stepper="true"]` controller (`− [ value ] +`).
 * Increments/decrements the inner `<input type="number">` by `data-step` within `[data-min, data-max]`
 * and dispatches a native `change` event so any parent form or widget reacts cleanly.
 */

function roundToStep(value: number, step: number): number {
  const stepStr = String(step)
  const decimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 0
  return Number(value.toFixed(decimals))
}

/**
 * Mounts `−` and `+` button handlers on a single `.number-stepper` container.
 */
function mountNumberStepper(root: HTMLElement): void {
  const input = root.querySelector<HTMLInputElement>('input.number-stepper-input')
  const downBtn = root.querySelector<HTMLButtonElement>('[data-stepper-action="down"]')
  const upBtn = root.querySelector<HTMLButtonElement>('[data-stepper-action="up"]')

  if (!input) {
    return
  }

  const step = Number(root.dataset.step ?? input.step) || 1
  const min = root.dataset.min !== undefined ? Number(root.dataset.min) : -Infinity
  const max = root.dataset.max !== undefined ? Number(root.dataset.max) : Infinity

  const applyDelta = (direction: -1 | 1) => {
    if (input.disabled || input.readOnly) {
      return
    }
    const current = Number(input.value)
    const base = Number.isFinite(current) ? current : Number.isFinite(min) ? min : 0
    const next = Math.max(min, Math.min(max, roundToStep(base + direction * step, step)))
    if (next !== current) {
      input.value = String(next)
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }

  downBtn?.addEventListener('click', () => applyDelta(-1))
  upBtn?.addEventListener('click', () => applyDelta(1))
}

function initAllNumberSteppers(): void {
  const steppers = document.querySelectorAll<HTMLElement>('[data-number-stepper="true"]')
  for (const stepper of steppers) {
    mountNumberStepper(stepper)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllNumberSteppers)
  } else {
    initAllNumberSteppers()
  }
}
