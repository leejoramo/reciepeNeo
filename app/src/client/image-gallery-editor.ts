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
  focalPoint?: string
  sizeBytes?: number
  url: string
}

interface ExistingGalleryItem {
  uid: string
  kind: 'existing'
  filename: string
  title: string
  focalPoint: string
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
  focalPoint: string
  autoDetectedFocal: boolean
  sizeBytes: number
  url: string
}

type GalleryItem = ExistingGalleryItem | NewGalleryItem

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'])

function getFileExt(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot >= 0 ? filename.slice(dot).toLowerCase() : ''
}

function isImageItem(filename: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith('image/')) {
    return true
  }
  return IMAGE_EXTENSIONS.has(getFileExt(filename))
}

function fileMatchesAccept(file: File, acceptTypesRaw: string): boolean {
  const tokens = acceptTypesRaw
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  if (tokens.length === 0) {
    return file.type.startsWith('image/')
  }
  const ext = getFileExt(file.name)
  const mime = (file.type || '').toLowerCase()
  for (const token of tokens) {
    if (token.startsWith('.')) {
      if (ext === token) {
        return true
      }
    } else if (token.endsWith('/*')) {
      const prefix = token.slice(0, -1)
      if (mime.startsWith(prefix)) {
        return true
      }
    } else if (mime === token) {
      return true
    }
  }
  return false
}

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
 * Parses `"X% Y%"` into numeric percentages `[x, y]`, defaulting to `[50, 50]`.
 */
function parseFocalCoords(focal: string): [number, number] {
  const m = focal.match(/^(\d+(?:\.\d+)?)%?\s+(\d+(?:\.\d+)?)%?$/)
  if (!m) {
    return [50, 50]
  }
  return [
    Math.round(Math.max(0, Math.min(100, Number(m[1])))),
    Math.round(Math.max(0, Math.min(100, Number(m[2])))),
  ]
}

/**
 * Content-aware smart focal-point detector using a downscaled 64x64 offscreen canvas.
 * Combines luminance edge energy, color saturation, and warm skin/food tone weighting
 * (biased gently toward the upper-center third) to keep faces and key subjects framed.
 */
function detectSmartFocalPoint(img: HTMLImageElement): string {
  if (!img.naturalWidth || !img.naturalHeight) {
    return '50% 50%'
  }
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    return '50% 50%'
  }

  try {
    ctx.drawImage(img, 0, 0, size, size)
    const { data } = ctx.getImageData(0, 0, size, size)
    const lum = new Float32Array(size * size)
    for (let i = 0; i < size * size; i++) {
      const idx = i * 4
      lum[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]
    }

    let sumX = 0
    let sumY = 0
    let totalW = 0

    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const p = y * size + x
        const idx = p * 4
        const r = data[idx]
        const g = data[idx + 1]
        const b = data[idx + 2]

        // Sobel-style edge magnitude
        const gx = Math.abs(lum[p + 1] - lum[p - 1])
        const gy = Math.abs(lum[p + size] - lum[p - size])
        const edge = (gx + gy) / 255

        // Saturation
        const maxC = Math.max(r, g, b)
        const minC = Math.min(r, g, b)
        const sat = maxC > 0 ? (maxC - minC) / maxC : 0

        // Warm skin/food tone heuristic
        const isWarmTone = r > 95 && g > 40 && b > 20 && r > g && r > b && r - minC > 15
        const warmBoost = isWarmTone ? 0.65 : 0

        // Gentle rule-of-thirds / upper-center prior
        const nx = x / (size - 1)
        const ny = y / (size - 1)
        const distFromUpperCenter = Math.hypot(nx - 0.5, ny - 0.42)
        const centerPrior = Math.max(0.15, 1 - distFromUpperCenter)

        const weight = (edge * 1.4 + sat * 0.8 + warmBoost + 0.05) * centerPrior
        sumX += nx * weight
        sumY += ny * weight
        totalW += weight
      }
    }

    if (totalW <= 0) {
      return '50% 50%'
    }
    const fx = Math.round(Math.max(10, Math.min(90, (sumX / totalW) * 100)))
    const fy = Math.round(Math.max(10, Math.min(90, (sumY / totalW) * 100)))
    return `${fx}% ${fy}%`
  } catch {
    return '50% 50%'
  }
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
  const acceptTypesRaw = root.dataset.acceptTypes || 'image/png,image/jpeg,image/webp'
  const emptyText = root.dataset.emptyText || 'No photos attached yet.'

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
    focalPoint: img.focalPoint || '50% 50%',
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
          focalPoint: item.focalPoint,
          deleted: item.deleted,
        })
      } else {
        dt.items.add(item.file)
        manifest.push({
          kind: 'new',
          uploadIndex,
          title: item.title,
          focalPoint: item.focalPoint,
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
      empty.textContent = emptyText
      cardsContainer.appendChild(empty)
      return
    }

    // Identify the first non-deleted image for the Cover badge
    const firstActiveImageUid =
      items.find(
        (i) =>
          (i.kind === 'new' || !i.deleted) &&
          isImageItem(i.filename, i.kind === 'new' ? i.file.type : undefined),
      )?.uid || null

    items.forEach((item, index) => {
      const isDeleted = item.kind === 'existing' && item.deleted
      const isImg = isImageItem(item.filename, item.kind === 'new' ? item.file.type : undefined)
      const card = document.createElement('article')
      card.className = `image-gallery-card${isDeleted ? ' is-deleted' : ''}${isImg ? '' : ' is-file'}`
      card.dataset.uid = item.uid
      if (enableReorder && !isReadonly) {
        card.draggable = true
      }

      // Thumbnail wrapper (photo with focal crosshair OR document file-type tile)
      const thumbWrap = document.createElement('div')
      thumbWrap.className = 'image-gallery-thumb-wrap'

      let imgEl: HTMLImageElement | null = null
      let focalDotEl: HTMLSpanElement | null = null

      if (isImg) {
        const img = document.createElement('img')
        img.src = item.url
        img.alt = item.title || item.filename
        img.className = 'image-gallery-thumb'
        img.style.objectPosition = item.focalPoint || '50% 50%'

        const focalDot = document.createElement('span')
        focalDot.className = 'image-gallery-focal-dot'
        focalDot.setAttribute('aria-hidden', 'true')
        const [initFx, initFy] = parseFocalCoords(item.focalPoint || '50% 50%')
        focalDot.style.left = `${initFx}%`
        focalDot.style.top = `${initFy}%`

        // Auto-detect smart focal point when a newly uploaded image finishes loading
        if (item.kind === 'new' && !item.autoDetectedFocal) {
          img.addEventListener('load', () => {
            if (item.autoDetectedFocal) {
              return
            }
            item.autoDetectedFocal = true
            const smart = detectSmartFocalPoint(img)
            item.focalPoint = smart
            img.style.objectPosition = smart
            const [sx, sy] = parseFocalCoords(smart)
            focalDot.style.left = `${sx}%`
            focalDot.style.top = `${sy}%`
            syncFormState()
          })
        }

        if (!isReadonly && !isDeleted) {
          img.title = 'Click anywhere on the photo to set the crop focal point'
          img.addEventListener('click', (e) => {
            const rect = img.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) {
              return
            }
            const x = Math.round(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)))
            const y = Math.round(Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100)))
            const nextFocal = `${x}% ${y}%`
            item.focalPoint = nextFocal
            if (item.kind === 'new') {
              item.autoDetectedFocal = true
            }
            img.style.objectPosition = nextFocal
            focalDot.style.left = `${x}%`
            focalDot.style.top = `${y}%`
            syncFormState()
          })
        }

        thumbWrap.appendChild(img)
        if (!isDeleted) {
          thumbWrap.appendChild(focalDot)
        }
        imgEl = img
        focalDotEl = focalDot
      } else {
        const tile = document.createElement('div')
        tile.className = 'image-gallery-file-tile'
        const extBadge = document.createElement('span')
        extBadge.className = 'image-gallery-file-ext'
        extBadge.textContent = (getFileExt(item.filename).replace(/^\./, '') || 'FILE').toUpperCase()
        const nameHint = document.createElement('span')
        nameHint.className = 'image-gallery-file-name'
        nameHint.textContent = item.filename
        tile.appendChild(extBadge)
        tile.appendChild(nameHint)
        thumbWrap.appendChild(tile)
      }

      if (coverBadge && isImg && item.uid === firstActiveImageUid) {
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
          if (imgEl) {
            imgEl.alt = labelText
          }
          const up = card.querySelector<HTMLButtonElement>('[data-gallery-move="up"]')
          const down = card.querySelector<HTMLButtonElement>('[data-gallery-move="down"]')
          const auto = card.querySelector<HTMLButtonElement>('[data-gallery-auto-focal="true"]')
          const view = card.querySelector<HTMLButtonElement>('[data-gallery-view="true"]')
          const del = card.querySelector<HTMLButtonElement>('[data-gallery-delete="true"]')
          up?.setAttribute('aria-label', `Move ${labelText} earlier`)
          down?.setAttribute('aria-label', `Move ${labelText} later`)
          auto?.setAttribute('aria-label', `Auto-detect focal point for ${labelText}`)
          view?.setAttribute('aria-label', `Preview ${labelText}`)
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

        if (isImg && imgEl && focalDotEl) {
          const boundImg = imgEl
          const boundDot = focalDotEl
          const autoBtn = document.createElement('button')
          autoBtn.type = 'button'
          autoBtn.className = 'image-gallery-icon-btn'
          autoBtn.dataset.galleryAutoFocal = 'true'
          autoBtn.title = 'Auto-detect focal point'
          autoBtn.setAttribute('aria-label', `Auto-detect focal point for ${item.title || item.filename}`)
          autoBtn.textContent = 'Auto'
          autoBtn.disabled = isDeleted
          autoBtn.addEventListener('click', () => {
            const smart = detectSmartFocalPoint(boundImg)
            item.focalPoint = smart
            if (item.kind === 'new') {
              item.autoDetectedFocal = true
            }
            boundImg.style.objectPosition = smart
            const [sx, sy] = parseFocalCoords(smart)
            boundDot.style.left = `${sx}%`
            boundDot.style.top = `${sy}%`
            syncFormState()
          })
          actions.appendChild(autoBtn)

          const zoomBtn = document.createElement('button')
          zoomBtn.type = 'button'
          zoomBtn.className = 'image-gallery-icon-btn'
          zoomBtn.dataset.galleryView = 'true'
          zoomBtn.title = 'Preview full photo'
          zoomBtn.setAttribute('aria-label', `Preview ${item.title || item.filename}`)
          zoomBtn.textContent = 'View'
          zoomBtn.addEventListener('click', () => {
            if (lightbox && lightboxImg) {
              lightboxImg.src = item.url
              lightboxImg.alt = item.title || item.filename
              if (lightboxCaption) {
                lightboxCaption.textContent = item.title || item.filename
              }
              lightbox.showModal()
            }
          })
          actions.appendChild(zoomBtn)
        } else if (!isImg && item.kind === 'existing' && item.url) {
          const openLink = document.createElement('a')
          openLink.href = item.url
          openLink.target = '_blank'
          openLink.rel = 'noopener noreferrer'
          openLink.className = 'image-gallery-icon-btn'
          openLink.textContent = 'Open'
          actions.appendChild(openLink)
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
      if (!fileMatchesAccept(file, acceptTypesRaw)) {
        continue
      }
      const isImg = isImageItem(file.name, file.type)
      items.push({
        uid: nextUid(),
        kind: 'new',
        file,
        filename: file.name,
        title: humanizeFilename(file.name),
        focalPoint: '50% 50%',
        autoDetectedFocal: !isImg,
        sizeBytes: file.size,
        url: isImg ? URL.createObjectURL(file) : '',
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
