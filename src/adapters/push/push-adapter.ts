import {
  PUSH_OPEN_MESSAGE,
  PUSH_RECEIVED_MESSAGE,
  pushHelpPlatform,
  pushStateFrom,
  safeAppPath,
  type PushDeviceSubscription,
  type PushPermission,
} from '@/domain/push'
import type { PushPort } from '@/ports/push-port'

/** How long `createSubscription` waits for the service worker to be ready. */
const READY_TIMEOUT_MS = 10_000

/** A base64url VAPID public key as the bytes `applicationServerKey` takes. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Whether `bytes` look like a VAPID public key (an uncompressed P-256 point). */
export function isVapidPublicKey(bytes: Uint8Array): boolean {
  return bytes.length === 65 && bytes[0] === 0x04
}

/** Whether a subscription's key (null when the browser does not expose it) is `expected`. */
export function sameKey(actual: ArrayBuffer | null | undefined, expected: Uint8Array): boolean {
  if (!actual) return true
  const bytes = new Uint8Array(actual)
  if (bytes.length !== expected.length) return false
  return bytes.every((byte, index) => byte === expected[index])
}

/** The endpoint and keys of a browser subscription; rejects when the browser gave no keys. */
export function toDeviceSubscription(
  subscription: Pick<PushSubscription, 'toJSON'>,
  userAgent: string | null,
): PushDeviceSubscription {
  const json = subscription.toJSON()
  const p256dh = json.keys?.p256dh
  const auth = json.keys?.auth
  if (!json.endpoint || !p256dh || !auth) throw new Error('Push subscription without keys')
  return { endpoint: json.endpoint, p256dh, auth, userAgent: userAgent?.slice(0, 512) ?? null }
}

function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean }
  let media: boolean
  try {
    media =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches
  } catch {
    media = false
  }
  return media || nav.standalone === true
}

function hasNotification(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window
}

function permission(): PushPermission {
  if (!hasNotification()) return 'default'
  const value = Notification.permission
  return value === 'granted' || value === 'denied' ? value : 'default'
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined
  try {
    return await navigator.serviceWorker.getRegistration()
  } catch {
    return undefined
  }
}

async function readyRegistration(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) throw new Error('No service worker support')
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Service worker not ready')), READY_TIMEOUT_MS)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The browser implementation of `PushPort`. `vapidPublicKey` is this build's
 * `VITE_VAPID_PUBLIC_KEY`; without it the state is `unsupported` and nothing subscribes.
 */
export function createPushAdapter(vapidPublicKey: string | undefined): PushPort {
  const key = vapidPublicKey?.trim() ? vapidPublicKey.trim() : null
  let keyBytes: Uint8Array<ArrayBuffer> | null = null
  try {
    keyBytes = key ? base64UrlToBytes(key) : null
  } catch {
    keyBytes = null
  }
  // A VAPID public key is an uncompressed P-256 point: 65 bytes starting with 0x04. A placeholder
  // (e.g. copied from .env.example) counts as no key.
  if (keyBytes && !isVapidPublicKey(keyBytes)) keyBytes = null

  return {
    getState() {
      return pushStateFrom({
        userAgent: navigator.userAgent,
        maxTouchPoints: navigator.maxTouchPoints ?? 0,
        standalone: standalone(),
        hasPushManager: typeof window !== 'undefined' && 'PushManager' in window,
        hasNotification: hasNotification(),
        hasServiceWorker: 'serviceWorker' in navigator,
        permission: permission(),
        configured: keyBytes !== null,
      })
    },

    onChange(listener) {
      const onVisible = () => {
        if (document.visibilityState === 'visible') listener()
      }
      document.addEventListener('visibilitychange', onVisible)
      window.addEventListener('focus', listener)
      let status: PermissionStatus | null = null
      let active = true
      navigator.permissions
        ?.query({ name: 'notifications' })
        .then((result) => {
          if (!active) return
          status = result
          status.addEventListener('change', listener)
        })
        .catch(() => {})
      return () => {
        active = false
        document.removeEventListener('visibilitychange', onVisible)
        window.removeEventListener('focus', listener)
        status?.removeEventListener('change', listener)
      }
    },

    async requestPermission() {
      if (!hasNotification()) return 'default'
      const result = await Notification.requestPermission()
      return result === 'granted' || result === 'denied' ? result : 'default'
    },

    async currentSubscription() {
      try {
        const subscription = await (await registration())?.pushManager.getSubscription()
        if (!subscription) return null
        if (keyBytes && !sameKey(subscription.options.applicationServerKey, keyBytes)) {
          // Made with another VAPID key (a rotated key): pushes to it would fail.
          await subscription.unsubscribe().catch(() => false)
          return null
        }
        return toDeviceSubscription(subscription, navigator.userAgent)
      } catch {
        return null
      }
    },

    async createSubscription() {
      if (!keyBytes) throw new Error('No VAPID public key in this build')
      const ready = await readyRegistration()
      const subscription = await ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes,
      })
      return toDeviceSubscription(subscription, navigator.userAgent)
    },

    async removeSubscription() {
      const subscription = await (
        await registration()
      )?.pushManager
        .getSubscription()
        .catch(() => null)
      if (!subscription) return null
      await subscription.unsubscribe()
      return subscription.endpoint
    },

    helpPlatform() {
      return pushHelpPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0, standalone())
    },

    onOpenUrl(callback) {
      if (!('serviceWorker' in navigator)) return () => {}
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: unknown; url?: unknown } | null
        if (data?.type !== PUSH_OPEN_MESSAGE) return
        const path = safeAppPath(data.url)
        if (path) callback(path)
      }
      navigator.serviceWorker.addEventListener('message', onMessage)
      return () => navigator.serviceWorker.removeEventListener('message', onMessage)
    },

    onPushReceived(callback) {
      if (!('serviceWorker' in navigator)) return () => {}
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: unknown } | null
        if (data?.type === PUSH_RECEIVED_MESSAGE) callback()
      }
      navigator.serviceWorker.addEventListener('message', onMessage)
      return () => navigator.serviceWorker.removeEventListener('message', onMessage)
    },
  }
}

/** The app's push adapter, on this build's VAPID public key (Vercel env per environment). */
export const pushAdapter: PushPort = createPushAdapter(import.meta.env.VITE_VAPID_PUBLIC_KEY)
