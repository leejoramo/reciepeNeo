/**
 * @file Interactive controls for the Recipe View page: photo lightbox,
 * ingredient checklist toggles, and print trigger.
 * (Scaling controls are handled by the standalone `scaling-control.ts` component.)
 */

function initRecipeView(): void {
  const lightbox = document.getElementById('image-lightbox-dialog') as HTMLDialogElement | null
  const lightboxImg = document.getElementById('lightbox-img') as HTMLImageElement | null
  const lightboxCaption = document.getElementById('lightbox-caption')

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
