/**
 * @file Real-time browser-side Zod v4 validation driven by `<script id="form-schema-data">`.
 * Uses the exact same `validateSubmission` logic as the server (with `jitless: true` for strict CSP).
 */

import type { ContentTypeDefinition } from '@/schemaEngine/types'
import { validateSubmission } from '@/shared/schema-builder'
import { readPageConfig } from './core'

interface ClientSchemaPayload {
  definition: ContentTypeDefinition
  currentState: string
  userRoles: string[]
}

/**
 * Extracts a normalized key/value record from an HTMLFormElement,
 * merging `newCategory` into `category` when present.
 */
function collectFormData(form: HTMLFormElement): Record<string, unknown> {
  const fd = new FormData(form)
  const record: Record<string, unknown> = {}
  for (const [key, val] of fd.entries()) {
    if (typeof val !== 'string') {
      continue
    }
    record[key] = val
  }
  if (typeof record.newCategory === 'string' && record.newCategory.trim()) {
    record.category = record.newCategory.trim()
  }
  return record
}

/**
 * Displays or clears an accessible field error message (`aria-invalid` + `#field_<name>_error`).
 */
function setFieldError(form: HTMLFormElement, fieldName: string, message: string): void {
  const errorEl = form.querySelector<HTMLElement>(`#field_${fieldName}_error`)
  const control = form.querySelector<HTMLElement>(`#field_${fieldName}`)
  if (errorEl) {
    errorEl.textContent = message
    errorEl.hidden = !message
  }
  if (control) {
    if (message) {
      control.setAttribute('aria-invalid', 'true')
    } else {
      control.removeAttribute('aria-invalid')
    }
  }
}

function initClientValidation(): void {
  const payload = readPageConfig<ClientSchemaPayload | null>('form-schema-data', null)
  if (!payload || !payload.definition) {
    return
  }

  const form = document.querySelector<HTMLFormElement>('form[data-schema-form="true"]')
  if (!form) {
    return
  }

  // Disable native HTML5 popups so our unified Zod error messages render consistently
  form.noValidate = true

  let activeTargetState = payload.currentState

  // Track which workflow submit button was clicked (e.g. Save Draft vs Publish)
  form.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[type="submit"][data-target-state]')
    if (btn && btn.dataset.targetState) {
      activeTargetState = btn.dataset.targetState
    }
  })

  // Per-field validation on blur
  form.addEventListener(
    'blur',
    (event) => {
      const target = event.target as HTMLElement | null
      const wrapper = target?.closest<HTMLElement>('[data-field-name]')
      const fieldName = wrapper?.dataset.fieldName
      if (!fieldName) {
        return
      }
      const data = collectFormData(form)
      const res = validateSubmission(payload.definition, data, {
        currentState: payload.currentState,
        userRoles: payload.userRoles,
        data,
      })
      setFieldError(form, fieldName, res.fieldErrors[fieldName] || '')
    },
    true,
  )

  // Full form validation on submit against the clicked workflow action's targetState
  form.addEventListener('submit', (event) => {
    const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null
    const targetState = submitter?.dataset.targetState || activeTargetState || payload.currentState

    const data = collectFormData(form)
    const res = validateSubmission(payload.definition, data, {
      currentState: targetState,
      userRoles: payload.userRoles,
      data,
    })

    for (const fieldName of Object.keys(payload.definition.fields)) {
      setFieldError(form, fieldName, res.fieldErrors[fieldName] || '')
    }

    if (!res.success) {
      event.preventDefault()
      const firstInvalidKey = Object.keys(res.fieldErrors)[0]
      if (firstInvalidKey) {
        const tiptapSurface = form.querySelector<HTMLElement>(
          `[data-field-id="field_${firstInvalidKey}"] .ProseMirror`,
        )
        if (tiptapSurface) {
          tiptapSurface.focus()
        } else {
          const firstEl = form.querySelector<HTMLElement>(`#field_${firstInvalidKey}`)
          firstEl?.focus()
        }
      }
    }
  })
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initClientValidation)
  } else {
    initClientValidation()
  }
}
