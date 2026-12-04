// Web Push sender for push-send (Story 6.3): VAPID (RFC 8292) + aes128gcm encryption (RFC 8291)
// through jsr:@negrel/webpush (Web Crypto, Deno-native). Keys come in the usual base64url form
// (`npx web-push generate-vapid-keys`): a 65-byte uncompressed public point and a 32-byte private
// scalar.
import * as webpush from '@negrel/webpush'
import type { DeviceResult, PushTarget } from './rules.ts'

export interface SendOptions {
  ttl: number
  urgency: 'high' | 'normal'
}

export interface Sender {
  send(target: PushTarget, payload: string, options: SendOptions): Promise<DeviceResult>
}

export interface VapidConfig {
  publicKey: string
  privateKey: string
  subject: string
}

export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) throw new Error('not base64url')
  const base64 = value.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * The VAPID key pair from the function secrets, or null when a value is missing or malformed
 * (wrong length, not base64url, not a P-256 key pair, subject not mailto: or https:).
 */
export async function importVapidConfig(
  config: Partial<VapidConfig>,
): Promise<{ keys: CryptoKeyPair; subject: string } | null> {
  const { publicKey, privateKey, subject } = config
  if (!publicKey || !privateKey || !subject) return null
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) return null
  try {
    const pub = decodeBase64Url(publicKey.trim())
    const priv = decodeBase64Url(privateKey.trim())
    if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return null
    const x = encodeBase64Url(pub.slice(1, 33))
    const y = encodeBase64Url(pub.slice(33, 65))
    const keys = await webpush.importVapidKeys({
      publicKey: { kty: 'EC', crv: 'P-256', x, y, ext: true },
      privateKey: { kty: 'EC', crv: 'P-256', x, y, d: encodeBase64Url(priv), ext: true },
    })
    // Prove the halves belong together: sign with the private key, verify with the public one.
    const probe = new TextEncoder().encode('proofy-vapid-probe')
    const algorithm = { name: 'ECDSA', hash: 'SHA-256' }
    const signature = await crypto.subtle.sign(algorithm, keys.privateKey, probe)
    if (!(await crypto.subtle.verify(algorithm, keys.publicKey, signature, probe))) return null
    return { keys, subject }
  } catch {
    return null
  }
}

/** A push service that does not answer within this many ms counts as a failure (retried). */
export const SEND_TIMEOUT_MS = 10_000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`push timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * A sender for one VAPID key pair. Each message gets a fresh application server (a new ECDH key,
 * RFC 8291). 2xx → ok; 404 or 410, or subscription keys that cannot be used → gone (the
 * subscription is deleted); any other status, a network error, a timeout or a server-side setup
 * error → failed (retried). A 401 or 403 means the push service refused our VAPID key (usually a
 * VAPID_PUBLIC_KEY that differs from the client's VITE_VAPID_PUBLIC_KEY): `onRefused` logs it.
 */
export function createWebPushSender(
  vapid: { keys: CryptoKeyPair; subject: string },
  {
    timeoutMs = SEND_TIMEOUT_MS,
    onRefused = (message: string) => console.error(message),
  }: { timeoutMs?: number; onRefused?: (message: string) => void } = {},
): Sender {
  return {
    async send(target, payload, { ttl, urgency }) {
      let server: webpush.ApplicationServer
      try {
        server = await webpush.ApplicationServer.new({
          contactInformation: vapid.subject,
          vapidKeys: vapid.keys,
        })
      } catch {
        // Our side, not the subscription's: never delete a device for it.
        return 'failed'
      }
      let subscriber: webpush.PushSubscriber
      try {
        subscriber = server.subscribe({
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        })
        // Bad subscription keys fail here, before anything is sent.
        await subscriber.getUaPublicKey()
        if (decodeBase64Url(target.auth).length < 16) throw new Error('auth secret too short')
      } catch {
        return 'gone'
      }
      try {
        await withTimeout(
          subscriber.pushTextMessage(payload, {
            ttl,
            urgency: urgency === 'high' ? webpush.Urgency.High : webpush.Urgency.Normal,
          }),
          timeoutMs,
        )
        return 'ok'
      } catch (error) {
        if (error instanceof webpush.PushMessageError) {
          const status = error.response.status
          await error.response.body?.cancel().catch(() => {})
          if (status === 401 || status === 403) {
            onRefused(
              `push-send: ${new URL(target.endpoint).hostname} refused the VAPID key (${status}); check that VAPID_PUBLIC_KEY matches the client's VITE_VAPID_PUBLIC_KEY`,
            )
          }
          return status === 404 || status === 410 ? 'gone' : 'failed'
        }
        return 'failed'
      }
    },
  }
}
