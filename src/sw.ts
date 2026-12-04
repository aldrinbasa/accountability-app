/// <reference lib="webworker" />
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import { CacheableResponsePlugin } from 'workbox-cacheable-response'
import { PHOTO_CACHE_MAX_ENTRIES, PHOTO_CACHE_NAME } from '@/domain/photo-cache'
import {
  parsePushPayload,
  PUSH_FALLBACK_URL,
  PUSH_OPEN_MESSAGE,
  PUSH_RECEIVED_MESSAGE,
  pushNotificationContent,
  safeAppPath,
} from '@/domain/push'

declare let self: ServiceWorkerGlobalScope

// vite-plugin-pwa (injectManifest) replaces self.__WB_MANIFEST with the build's asset list (app
// shell, fonts, icons, manifest). The one runtime cache is check-in photos (Story 3.4). Push and
// notification taps since Story 6.1 (bottom of this file).
cleanupOutdatedCaches()
precacheAndRoute(self.__WB_MANIFEST)

// SPA navigation fallback: any route (/today from the manifest start_url, a tab reload) gets the
// precached app shell, so the installed app opens offline.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')))

// Check-in photos (Story 3.4, AD-9): signed Storage URLs carry a fresh token every 10 minutes, so
// the cache key is the object URL without its query (the object path). Cache first: a photo never
// changes once uploaded. Only full 200 answers are kept (the page loads photos with CORS, so they are
// readable, never opaque), at most 150 photos, least recently used out first. Offline, the page asks
// for the token-less URL and only this cache can answer it. Separate from the outbox's blobs, which
// live in IndexedDB.
const PHOTO_PATH = '/storage/v1/object/sign/checkins/'

function withoutQuery(url: string): string {
  const parsed = new URL(url)
  return `${parsed.origin}${parsed.pathname}`
}

registerRoute(
  ({ url, request }) => request.method === 'GET' && url.pathname.includes(PHOTO_PATH),
  new CacheFirst({
    cacheName: PHOTO_CACHE_NAME,
    plugins: [
      {
        cacheKeyWillBeUsed: async ({ request }) => withoutQuery(request.url),
      },
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: PHOTO_CACHE_MAX_ENTRIES, purgeOnQuotaError: true }),
    ],
  }),
)

// Lets the page activate a waiting worker when the user accepts an update (prompt mode).
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') void self.skipWaiting()
})

// Push (Story 6.1, AD-13). Every push shows a notification: iOS revokes a subscription that gets
// pushes without one. A notification row's payload (Story 6.2) gets its text and url from the same
// copy and route tables as the bell list, and `tag` = the row id; anything missing or malformed falls
// back to "Proofy" / "Something new is waiting in Proofy." and /notifications. Open windows then get
// a message so the app refetches the notifications and the focused group's Today (AD-12).
const NOTIFICATION_ICON = '/icons/icon-192.png'

function pushText(event: PushEvent): string | null {
  try {
    return event.data?.text() ?? null
  } catch {
    return null
  }
}

self.addEventListener('push', (event) => {
  const content = pushNotificationContent(parsePushPayload(pushText(event)))
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(content.title, {
        body: content.body,
        icon: NOTIFICATION_ICON,
        data: { url: content.url },
        ...(content.tag ? { tag: content.tag } : {}),
      })
      const windows = await self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .catch(() => [])
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin) {
          client.postMessage({ type: PUSH_RECEIVED_MESSAGE })
        }
      }
    })(),
  )
})

// A tap: close it, then route an open Proofy window in place (the app listens for the message and
// navigates without a reload) and focus it, or open a new window at the url.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data as { url?: unknown } | null
  const url = safeAppPath(data?.url) ?? PUSH_FALLBACK_URL
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const ours = windows.filter((client) => new URL(client.url).origin === self.location.origin)
      // The window the member is looking at first, then any visible one, then any.
      const open =
        ours.find((client) => client.focused) ??
        ours.find((client) => client.visibilityState === 'visible') ??
        ours[0]
      if (open) {
        open.postMessage({ type: PUSH_OPEN_MESSAGE, url })
        await open.focus().catch(() => undefined)
        return
      }
      await self.clients.openWindow(url)
    })(),
  )
})
