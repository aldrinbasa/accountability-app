// The real Web Push sender against a stubbed fetch, with throwaway keys made in the test: VAPID
// header, TTL and urgency, a payload the subscriber can decrypt (RFC 8291), and the status mapping.
import { assert, assertEquals } from '@std/assert'
import {
  createWebPushSender,
  decodeBase64Url,
  encodeBase64Url,
  importVapidConfig,
} from './sender.ts'
import type { PushTarget } from './rules.ts'

const subtle = crypto.subtle
const enc = new TextEncoder()

async function vapidPair() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const publicKey = encodeBase64Url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)))
  const jwk = await subtle.exportKey('jwk', pair.privateKey)
  return { publicKey, privateKey: jwk.d!, subject: 'mailto:push@example.test' }
}

async function subscriber(endpoint = 'https://fcm.googleapis.com/fcm/send/test-device') {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const publicRaw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
  const auth = crypto.getRandomValues(new Uint8Array(16))
  const target: PushTarget = {
    id: 'sub-1',
    endpoint,
    p256dh: encodeBase64Url(publicRaw),
    auth: encodeBase64Url(auth),
  }
  return { pair, publicRaw, auth, target }
}

async function hmac(
  key: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await subtle.sign('HMAC', k, data))
}

const concat = (...parts: Uint8Array<ArrayBuffer>[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** The user agent's side of RFC 8291 (aes128gcm, one record). */
async function decrypt(
  body: Uint8Array,
  sub: Awaited<ReturnType<typeof subscriber>>,
): Promise<string> {
  const salt = body.slice(0, 16)
  const idlen = body[20]
  const asPublic = body.slice(21, 21 + idlen)
  const ciphertext = body.slice(21 + idlen)
  const asKey = await subtle.importKey(
    'raw',
    asPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const ecdh = new Uint8Array(
    await subtle.deriveBits({ name: 'ECDH', public: asKey }, sub.pair.privateKey, 256),
  )
  const prkKey = await hmac(sub.auth, ecdh)
  const keyInfo = concat(
    enc.encode('WebPush: info\0'),
    sub.publicRaw,
    asPublic,
    new Uint8Array([1]),
  )
  const ikm = (await hmac(prkKey, keyInfo)).slice(0, 32)
  const prk = await hmac(salt, ikm)
  const cek = (
    await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))
  ).slice(0, 16)
  const nonce = (
    await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))
  ).slice(0, 12)
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
  const plain = new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext),
  )
  let end = plain.length - 1
  while (end >= 0 && plain[end] === 0) end -= 1
  assertEquals(plain[end], 2, 'last record delimiter')
  return new TextDecoder().decode(plain.slice(0, end))
}

function stubFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = []
  const original = globalThis.fetch
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return Promise.resolve(respond())
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = original) }
}

Deno.test('VAPID config: missing or malformed values are refused', async () => {
  const good = await vapidPair()
  const other = await vapidPair()
  assert((await importVapidConfig(good)) !== null)
  assertEquals(await importVapidConfig({}), null)
  assertEquals(await importVapidConfig({ ...good, subject: undefined }), null)
  assertEquals(await importVapidConfig({ ...good, subject: 'push@example.test' }), null)
  assertEquals(await importVapidConfig({ ...good, publicKey: 'abc' }), null)
  assertEquals(await importVapidConfig({ ...good, privateKey: 'not base64url!' }), null)
  assertEquals(
    await importVapidConfig({ ...good, privateKey: other.privateKey }),
    null,
    'halves of two pairs',
  )
})

Deno.test(
  'a push: VAPID header for the endpoint origin, TTL, urgency, aes128gcm body the device decrypts',
  async () => {
    const keys = await vapidPair()
    const vapid = (await importVapidConfig(keys))!
    const sub = await subscriber()
    const fetch = stubFetch(() => new Response(null, { status: 201 }))
    try {
      const payload = JSON.stringify({
        notification_id: 'n1',
        type: 'nudge',
        params: { group_name: 'Hikers' },
      })
      const result = await createWebPushSender(vapid).send(sub.target, payload, {
        ttl: 3600,
        urgency: 'high',
      })
      assertEquals(result, 'ok')
      assertEquals(fetch.calls.length, 1)
      const { url, init } = fetch.calls[0]
      assertEquals(url, sub.target.endpoint)
      assertEquals(init.method, 'POST')
      const headers = new Headers(init.headers)
      assertEquals(headers.get('TTL'), '3600')
      assertEquals(headers.get('Urgency'), 'high')
      assertEquals(headers.get('Content-Encoding'), 'aes128gcm')

      const auth = headers.get('Authorization')!
      const match = /^vapid t=([^,]+), k=(.+)$/.exec(auth)
      assert(match, auth)
      assertEquals(match[2], keys.publicKey)
      const [h, p, s] = match[1].split('.')
      const claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(p)))
      assertEquals(claims.aud, 'https://fcm.googleapis.com')
      assertEquals(claims.sub, 'mailto:push@example.test')
      assert(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600)
      const verifyKey = await subtle.importKey(
        'raw',
        decodeBase64Url(keys.publicKey),
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      )
      assert(
        await subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          verifyKey,
          decodeBase64Url(s),
          enc.encode(`${h}.${p}`),
        ),
        'JWT signed by the VAPID key',
      )

      const body = new Uint8Array(init.body as ArrayBuffer)
      assert(body.length < 4096, `record under 4 KB (${body.length})`)
      assertEquals(await decrypt(body, sub), payload)
    } finally {
      fetch.restore()
    }
  },
)

Deno.test('each message uses a fresh application-server key', async () => {
  const vapid = (await importVapidConfig(await vapidPair()))!
  const sub = await subscriber()
  const fetch = stubFetch(() => new Response(null, { status: 201 }))
  try {
    const sender = createWebPushSender(vapid)
    await sender.send(sub.target, '{}', { ttl: 60, urgency: 'normal' })
    await sender.send(sub.target, '{}', { ttl: 60, urgency: 'normal' })
    const keyOf = (i: number) =>
      encodeBase64Url(new Uint8Array(fetch.calls[i].init.body as ArrayBuffer).slice(21, 86))
    assert(keyOf(0) !== keyOf(1))
    assertEquals(new Headers(fetch.calls[0].init.headers).get('Urgency'), 'normal')
  } finally {
    fetch.restore()
  }
})

Deno.test(
  'status mapping: 404 and 410 gone, 429 and 500 failed, network error failed',
  async () => {
    const vapid = (await importVapidConfig(await vapidPair()))!
    const sub = await subscriber()
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => new Response('gone', { status: 410 }), 'gone'],
      [() => new Response('nf', { status: 404 }), 'gone'],
      [() => new Response('slow down', { status: 429 }), 'failed'],
      [() => new Response('oops', { status: 500 }), 'failed'],
      [() => Promise.reject(new TypeError('network down')), 'failed'],
    ]
    for (const [respond, expected] of cases) {
      const fetch = stubFetch(respond)
      try {
        assertEquals(
          await createWebPushSender(vapid).send(sub.target, '{}', { ttl: 60, urgency: 'normal' }),
          expected,
        )
      } finally {
        fetch.restore()
      }
    }
  },
)

Deno.test('a push service that never answers times out as failed', async () => {
  const vapid = (await importVapidConfig(await vapidPair()))!
  const sub = await subscriber()
  let release: () => void = () => {}
  const fetch = stubFetch(
    () =>
      new Promise<Response>(
        (resolve) => (release = () => resolve(new Response(null, { status: 201 }))),
      ),
  )
  try {
    assertEquals(
      await createWebPushSender(vapid, { timeoutMs: 50 }).send(sub.target, '{}', {
        ttl: 60,
        urgency: 'normal',
      }),
      'failed',
    )
  } finally {
    release()
    fetch.restore()
  }
})

Deno.test('subscription keys that cannot be used count as gone, nothing is posted', async () => {
  const vapid = (await importVapidConfig(await vapidPair()))!
  const sub = await subscriber()
  const fetch = stubFetch(() => new Response(null, { status: 201 }))
  try {
    const sender = createWebPushSender(vapid)
    assertEquals(
      await sender.send({ ...sub.target, p256dh: 'AAAA' }, '{}', { ttl: 60, urgency: 'normal' }),
      'gone',
    )
    assertEquals(
      await sender.send({ ...sub.target, auth: 'not base64!' }, '{}', {
        ttl: 60,
        urgency: 'normal',
      }),
      'gone',
    )
    assertEquals(fetch.calls.length, 0)
  } finally {
    fetch.restore()
  }
})

Deno.test('401 or 403: failed, with one log line naming the VAPID key mismatch', async () => {
  const vapid = (await importVapidConfig(await vapidPair()))!
  const sub = await subscriber('https://web.push.apple.com/device')
  const logs: string[] = []
  for (const status of [401, 403]) {
    const fetch = stubFetch(() => new Response('BadJwtToken', { status }))
    try {
      const result = await createWebPushSender(vapid, { onRefused: (m) => logs.push(m) }).send(
        sub.target,
        '{}',
        { ttl: 60, urgency: 'normal' },
      )
      assertEquals(result, 'failed')
    } finally {
      fetch.restore()
    }
  }
  assertEquals(logs.length, 2)
  assert(logs[1].includes('web.push.apple.com refused the VAPID key (403)'), logs[1])
})

Deno.test('a server-side setup error is failed, never gone (the device is kept)', async () => {
  const vapid = (await importVapidConfig(await vapidPair()))!
  const sub = await subscriber()
  const proto = Object.getPrototypeOf(crypto.subtle) as SubtleCrypto
  const original = proto.generateKey
  proto.generateKey = (() => Promise.reject(new Error('no entropy'))) as typeof original
  const fetch = stubFetch(() => new Response(null, { status: 201 }))
  try {
    assertEquals(
      await createWebPushSender(vapid).send(sub.target, '{}', { ttl: 60, urgency: 'normal' }),
      'failed',
    )
    assertEquals(fetch.calls.length, 0)
  } finally {
    proto.generateKey = original
    fetch.restore()
  }
})
