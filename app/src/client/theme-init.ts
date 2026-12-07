/**
 * @file Synchronous `<head>` theme initializer preventing flash of wrong color theme (FOUC).
 * Runs before `<body>` paints so `data-palette`, `data-scheme`, `data-theme`, and `color-scheme`
 * match `localStorage.rs_theme` (defaulting to WCAG 2.1 AA `'neo'`).
 */

try {
  const saved = window.localStorage.getItem('rs_theme') || 'neo'
  const root = document.documentElement
  if (saved === 'neo') {
    root.setAttribute('data-palette', 'neo')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (saved === 'neo-dark') {
    root.setAttribute('data-palette', 'neo')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else if (saved === 'neo2') {
    root.setAttribute('data-palette', 'neo2')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (saved === 'neo2-dark') {
    root.setAttribute('data-palette', 'neo2')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else if (saved === 'light') {
    root.setAttribute('data-palette', 'default')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (saved === 'dark') {
    root.setAttribute('data-palette', 'default')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else {
    root.setAttribute('data-palette', 'default')
    root.removeAttribute('data-scheme')
    root.removeAttribute('data-theme')
    root.style.colorScheme = ''
  }
} catch {
  // Ignore storage access errors
}
