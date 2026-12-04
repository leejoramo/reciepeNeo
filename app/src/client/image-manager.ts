/**
 * @file Image Manager gallery lightbox (`<dialog>`) and delete confirmation handlers.
 */

function initImageManager(): void {
  const lightbox = document.getElementById('image-lightbox-dialog') as HTMLDialogElement | null
  const lightboxImg = document.getElementById('lightbox-img') as HTMLImageElement | null
  const lightboxCaption = document.getElementById('lightbox-caption')

  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]')
    if (!target) {
      return
    }
    const action = target.dataset.action
    if (action === 'open-lightbox' && lightbox && lightboxImg) {
      lightboxImg.src = target.dataset.fullSrc || ''
      lightboxImg.alt = target.dataset.caption || 'Recipe image'
      if (lightboxCaption) {
        lightboxCaption.textContent = target.dataset.caption || 'Image Preview'
      }
      lightbox.showModal()
    } else if (action === 'close-lightbox' && lightbox) {
      lightbox.close()
    } else if (action === 'confirm-delete-image') {
      const name = target.dataset.filename || 'this image'
      if (!window.confirm(`Delete "${name}"?`)) {
        event.preventDefault()
      }
    }
  })
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initImageManager)
  } else {
    initImageManager()
  }
}
