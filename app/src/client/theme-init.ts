/**
 * @file Synchronous `<head>` theme initializer preventing flash of wrong color theme (FOUC).
 * Runs before `<body>` paints so `data-theme` and `color-scheme` match `localStorage.rs_theme`
 * (defaulting to `'neo'`).
 */

try {
  const saved = window.localStorage.getItem('rs_theme') || 'neo2'
  if (saved === 'neo' || saved === 'neo2' || saved === 'light') {
    document.documentElement.setAttribute('data-theme', saved)
    document.documentElement.style.colorScheme = 'light'
  } else if (saved === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.documentElement.style.colorScheme = 'dark'
  } else {
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.style.colorScheme = ''
  }
} catch {
  // Ignore storage access errors
}
