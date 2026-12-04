/**
 * @file Interactive controls for the Recipe View page: scaling buttons,
 * ingredient checklist toggles, and print trigger.
 */

function navigateWithScale(scale: number): void {
  const url = new URL(window.location.href)
  url.searchParams.set('scale', String(scale))
  window.location.href = url.toString()
}

function initRecipeView(): void {
  const customInput = document.getElementById('custom-scale-input') as HTMLInputElement | null
  const lightbox = document.getElementById('image-lightbox-dialog') as HTMLDialogElement | null
  const lightboxImg = document.getElementById('lightbox-img') as HTMLImageElement | null
  const lightboxCaption = document.getElementById('lightbox-caption')

  if (customInput) {
    let scaleTimer: ReturnType<typeof setTimeout> | null = null
    const applyIfChanged = () => {
      const val = Number(customInput.value)
      const current = Number(customInput.dataset.currentScale)
      if (Number.isFinite(val) && val > 0 && val <= 50 && val !== current) {
        navigateWithScale(val)
      }
    }

    customInput.addEventListener('change', () => {
      if (scaleTimer) {
        clearTimeout(scaleTimer)
      }
      applyIfChanged()
    })

    customInput.addEventListener('input', () => {
      if (scaleTimer) {
        clearTimeout(scaleTimer)
      }
      scaleTimer = setTimeout(applyIfChanged, 500)
    })
  }

  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]')
    if (!target) {
      return
    }
    const action = target.dataset.action
    if (action === 'print-recipe') {
      window.print()
    } else if (action === 'open-lightbox' && lightbox && lightboxImg) {
      lightboxImg.src = target.dataset.fullSrc || ''
      lightboxImg.alt = target.dataset.caption || 'Recipe photo'
      if (lightboxCaption) {
        lightboxCaption.textContent = target.dataset.caption || 'Photo Preview'
      }
      lightbox.showModal()
    } else if (action === 'close-lightbox' && lightbox) {
      lightbox.close()
    }
  })

  // Enhance ingredient list items with native checkboxes while preserving <ul><li> semantics
  const ingredientsRoot = document.getElementById('recipe-ingredients')
  if (ingredientsRoot) {
    const items = ingredientsRoot.querySelectorAll<HTMLLIElement>('li')
    for (const li of items) {
      const label = document.createElement('label')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.addEventListener('change', () => {
        li.classList.toggle('ingredient-checked', checkbox.checked)
      })
      label.appendChild(checkbox)
      label.appendChild(document.createTextNode(' '))
      while (li.firstChild) {
        label.appendChild(li.firstChild)
      }
      li.appendChild(label)
    }
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initRecipeView)
  } else {
    initRecipeView()
  }
}
