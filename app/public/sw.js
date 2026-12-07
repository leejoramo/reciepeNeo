/**
 * Minimal network-first Service Worker for installable PWA support.
 * Intentionally does NOT cache private authenticated HTML, API JSON, or private images.
 * Ready for Phase B VAPID Web Push (`push` & `notificationclick` listeners) once HTTPS is live.
 */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})
