/**
 * @file Reusable schema-driven image gallery editor (multi-instance).
 * Progressively enhances `[data-image-gallery-editor="true"]` containers:
 * - Renders existing photos + newly dropped/selected files as editable cards
 * - Supports editable title/alt text, Move Up/Down buttons, HTML5 drag-and-drop sorting,
 *   and staged Delete/Undo before form submission
 * - Syncs `<input type="file">` via DataTransfer and `<input type="hidden" name="*_manifest">`
 *   so everything saves atomically when the parent form submits
 */

interface InitialImageData {
  filename: string
  title: string
  sizeBytes?: number
  url: string
}

interface ExistingGalleryItem {
  uid: string
  kind: 'existing'
  filename: string
  title: string
  sizeBytes: number
  url: string
  deleted: boolean
}

interface NewGalleryItem {
  uid: string
  kind: 'new'
  file: File
  filename: string
  title: string
  sizeBytes: number
  url: string
}

type GalleryItem = ExistingGalleryItem | NewGalleryItem

let uidSeq = 0
function nextUid(): string {
  uidSeq += 1
  return `img_${uidSeq}`
}

/**
 * Converts a filename into a clean human-readable default title/alt text.
 */
function humanizeFilename(filename: string): string {
  const dot = filename.lastIndexOf('.')
  const base = dot > 0 ? filename.slice(0, dot) : filename
  const cleaned = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) {
    return 'Photo'
  }
  return cleaned
    .split(' ')
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ')
}

function formatKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return ''
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * Mounts an independent editable, sortable image gallery on a single `.image-gallery-editor` container.
 */
function mountImageGalleryEditor(root: HTMLElement): void {
  const initialScript = root.querySelector<HTMLScriptElement>('script.image-gallery-initial')
  const manifestInput = root.querySelector<HTMLInputElement>('input.image-gallery-manifest')
  const dropzone = root.querySelector<HTMLElement>('[data-gallery-dropzone="true"]')
  const fileInput = root.querySelector<HTMLInputElement>('input.image-gallery-file-input')
  const cardsContainer = root.querySelector<HTMLElement>('.image-gallery-cards')
  const lightbox = root.querySelector<HTMLDialogElement>('dialog.image-gallery-lightbox')
  const lightboxImg = root.querySelector<HTMLImageElement>('img.image-gallery-lightbox-img')
  const lightboxCaption = root.querySelector<HTMLElement>('.image-gallery-lightbox-caption')

  if (!manifestInput || !cardsContainer) {
    return
  }

  const isReadonly = root.dataset.readonly === 'true'
  const enableReorder = root.dataset.enableReorder !== 'false'
  const enableCaptions = root.dataset.enableCaptions !== 'false'
  const coverBadge = root.dataset.coverBadge !== 'false'

  let initialData: InitialImageData[] = []
  if (initialScript?.textContent) {
    try {
      const parsed = JSON.parse(initialScript.textContent)
      if (Array.isArray(parsed)) {
        initialData = parsed as InitialImageData[]
      }
    } catch {
      initialData = []
    }
  }

  const items: GalleryItem[] = initialData.map((img) => ({
    uid: nextUid(),
    kind: 'existing',
    filename: img.filename,
    title: img.title || humanizeFilename(img.filename),
    sizeBytes: img.sizeBytes || 0,
    url: img.url,
    deleted: false,
  }))

  let draggedUid: string | null = null

  /**
   * Synchronizes the hidden JSON manifest and the native `<input type="file">` DataTransfer list.
   */
  const syncFormState = () => {
    const dt = new DataTransfer()
    let uploadIndex = 0
    const manifest: Array<Record<string, unknown>> = []

    for (const item of items) {
      if (item.kind === 'existing') {
        manifest.push({
          kind: 'existing',
          filename: item.filename,
          title: item.title,
          deleted: item.deleted,
        })
      } else {
        dt.items.add(item.file)
        manifest.push({
          kind: 'new',
          uploadIndex,
          title: item.title,
        })
        uploadIndex += 1
      }
    }

    if (fileInput) {
      fileInput.files = dt.files
    }
    manifestInput.value = JSON.stringify(manifest)
  }

  const moveItem = (index: number, targetIndex: number) => {
    if (
      index < 0 ||
      index >= items.length ||
      targetIndex < 0 ||
      targetIndex >= items.length ||
      index === targetIndex
    ) {
      return
    }
    const [moved] = items.splice(index, 1)
    items.splice(targetIndex, 0, moved)
    syncFormState()
    renderCards()
  }

  const renderCards = () => {
    cardsContainer.innerHTML = ''
    if (items.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'image-gallery-empty'
      empty.textContent = 'No photos attached yet.'
      cardsContainer.appendChild(empty)
      return
    }

    // Identify the first non-deleted image for the Cover badge
    const firstActiveUid = items.find((i) => i.kind === 'new' || !i.deleted)?.uid || null

    items.forEach((item, index) => {
      const isDeleted = item.kind === 'existing' && item.deleted
      const card = document.createElement('article')
      card.className = `image-gallery-card${isDeleted ? ' is-deleted' : ''}`
      card.dataset.uid = item.uid
      if (enableReorder && !isReadonly) {
        card.draggable = true
      }

      // Thumbnail wrapper + badges
      const thumbWrap = document.createElement('div')
      thumbWrap.className = 'image-gallery-thumb-wrap'

      const img = document.createElement('img')
      img.src = item.url
      img.alt = item.title || item.filename
      img.className = 'image-gallery-thumb'
      img.addEventListener('click', () => {
        if (lightbox && lightboxImg) {
          lightboxImg.src = item.url
          lightboxImg.alt = item.title || item.filename
          if (lightboxCaption) {
            lightboxCaption.textContent = item.title || item.filename
          }
          lightbox.showModal()
        }
      })
      thumbWrap.appendChild(img)

      if (coverBadge && item.uid === firstActiveUid) {
        const badge = document.createElement('span')
        badge.className = 'image-gallery-badge is-cover'
        badge.textContent = 'Cover'
        thumbWrap.appendChild(badge)
      } else if (item.kind === 'new') {
        const badge = document.createElement('span')
        badge.className = 'image-gallery-badge is-new'
        badge.textContent = 'New'
        thumbWrap.appendChild(badge)
      } else if (isDeleted) {
        const badge = document.createElement('span')
        badge.className = 'image-gallery-badge is-deleted'
        badge.textContent = 'Will Delete'
        thumbWrap.appendChild(badge)
      }

      card.appendChild(thumbWrap)

      // Card body: Title/Alt input + meta
      const body = document.createElement('div')
      body.className = 'image-gallery-card-body'

      if (enableCaptions) {
        const titleInputId = `${item.uid}_title`
        const titleLabel = document.createElement('label')
        titleLabel.htmlFor = titleInputId
        titleLabel.className = 'image-gallery-title-label'
        titleLabel.textContent = 'Title / Alt Text'

        const titleInput = document.createElement('input')
        titleInput.type = 'text'
        titleInput.id = titleInputId
        titleInput.className = 'image-gallery-title-input'
        titleInput.value = item.title
        titleInput.placeholder = 'Describe this photo...'
        titleInput.disabled = isReadonly || isDeleted
        titleInput.addEventListener('input', () => {
          item.title = titleInput.value
          const labelText = item.title || item.filename
          img.alt = labelText
          const up = card.querySelector<HTMLButtonElement>('[data-gallery-move="up"]')
          const down = card.querySelector<HTMLButtonElement>('[data-gallery-move="down"]')
          const del = card.querySelector<HTMLButtonElement>('[data-gallery-delete="true"]')
          up?.setAttribute('aria-label', `Move ${labelText} earlier`)
          down?.setAttribute('aria-label', `Move ${labelText} later`)
          if (del) {
            del.setAttribute(
              'aria-label',
              isDeleted ? `Undo delete ${labelText}` : `Delete ${labelText}`,
            )
          }
          syncFormState()
        })

        body.appendChild(titleLabel)
        body.appendChild(titleInput)
      }

      const meta = document.createElement('small')
      meta.className = 'image-gallery-meta'
      const kb = formatKb(item.sizeBytes)
      meta.textContent = kb ? `${item.filename} · ${kb}` : item.filename
      body.appendChild(meta)

      card.appendChild(body)

      // Controls: Up / Down + Delete / Undo
      if (!isReadonly) {
        const actions = document.createElement('div')
        actions.className = 'image-gallery-actions'

        if (enableReorder) {
          const upBtn = document.createElement('button')
          upBtn.type = 'button'
          upBtn.className = 'image-gallery-icon-btn'
          upBtn.dataset.galleryMove = 'up'
          upBtn.title = 'Move earlier'
          upBtn.setAttribute('aria-label', `Move ${item.title || item.filename} earlier`)
          upBtn.textContent = '↑'
          upBtn.disabled = index === 0
          upBtn.addEventListener('click', () => moveItem(index, index - 1))

          const downBtn = document.createElement('button')
          downBtn.type = 'button'
          downBtn.className = 'image-gallery-icon-btn'
          downBtn.dataset.galleryMove = 'down'
          downBtn.title = 'Move later'
          downBtn.setAttribute('aria-label', `Move ${item.title || item.filename} later`)
          downBtn.textContent = '↓'
          downBtn.disabled = index === items.length - 1
          downBtn.addEventListener('click', () => moveItem(index, index + 1))

          actions.appendChild(upBtn)
          actions.appendChild(downBtn)
        }

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = isDeleted ? 'image-gallery-icon-btn' : 'image-gallery-icon-btn is-danger'
        delBtn.dataset.galleryDelete = 'true'
        delBtn.textContent = isDeleted ? 'Undo' : 'Delete'
        delBtn.setAttribute(
          'aria-label',
          isDeleted
            ? `Undo delete ${item.title || item.filename}`
            : `Delete ${item.title || item.filename}`,
        )
        delBtn.addEventListener('click', () => {
          if (item.kind === 'new') {
            URL.revokeObjectURL(item.url)
            items.splice(index, 1)
          } else {
            item.deleted = !item.deleted
          }
          syncFormState()
          renderCards()
        })

        actions.appendChild(delBtn)
        card.appendChild(actions)
      }

      // Drag-and-drop card reordering
      if (enableReorder && !isReadonly) {
        card.addEventListener('dragstart', (e) => {
          draggedUid = item.uid
          card.classList.add('is-dragging')
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', item.uid)
          }
        })
        card.addEventListener('dragend', () => {
          draggedUid = null
          card.classList.remove('is-dragging')
        })
        card.addEventListener('dragover', (e) => {
          if (!draggedUid || draggedUid === item.uid) {
            return
          }
          e.preventDefault()
          card.classList.add('is-drop-target')
        })
        card.addEventListener('dragleave', () => {
          card.classList.remove('is-drop-target')
        })
        card.addEventListener('drop', (e) => {
          e.preventDefault()
          card.classList.remove('is-drop-target')
          if (!draggedUid || draggedUid === item.uid) {
            return
          }
          const fromIdx = items.findIndex((i) => i.uid === draggedUid)
          const toIdx = items.findIndex((i) => i.uid === item.uid)
          if (fromIdx !== -1 && toIdx !== -1) {
            moveItem(fromIdx, toIdx)
          }
        })
      }

      cardsContainer.appendChild(card)
    })
  }

  const addFiles = (files: FileList | File[]) => {
    let added = false
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) {
        continue
      }
      items.push({
        uid: nextUid(),
        kind: 'new',
        file,
        filename: file.name,
        title: humanizeFilename(file.name),
        sizeBytes: file.size,
        url: URL.createObjectURL(file),
      })
      added = true
    }
    if (added) {
      syncFormState()
      renderCards()
    }
  }

  if (fileInput && !isReadonly) {
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        const picked = Array.from(fileInput.files)
        addFiles(picked)
      }
    })
  }

  if (dropzone && !isReadonly) {
    dropzone.addEventListener('dragover', (e) => {
      // Ignore internal card drags
      if (draggedUid) {
        return
      }
      e.preventDefault()
      dropzone.classList.add('is-dragover')
    })
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'))
    dropzone.addEventListener('drop', (e) => {
      if (draggedUid) {
        return
      }
      e.preventDefault()
      dropzone.classList.remove('is-dragover')
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        addFiles(e.dataTransfer.files)
      }
    })
  }

  const closeBtn = root.querySelector<HTMLElement>('[data-gallery-action="close-lightbox"]')
  closeBtn?.addEventListener('click', () => lightbox?.close())

  // Initial sync & render
  syncFormState()
  renderCards()
}

function initAllImageGalleries(): void {
  const editors = document.querySelectorAll<HTMLElement>('[data-image-gallery-editor="true"]')
  for (const editor of editors) {
    mountImageGalleryEditor(editor)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllImageGalleries)
  } else {
    initAllImageGalleries()
  }
}
