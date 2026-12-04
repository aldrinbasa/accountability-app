import { PUSH_OPEN_MESSAGE, PUSH_RECEIVED_MESSAGE } from '@/domain/push'
import {
  base64UrlToBytes,
  createPushAdapter,
  isVapidPublicKey,
  sameKey,
  toDeviceSubscription,
} from '@/adapters/push/push-adapter'

// A real-shaped VAPID public key (65 bytes, 0x04 first); its private half was never kept.
const KEY = `BA${'A'.repeat(85)}`

describe('base64UrlToBytes / isVapidPublicKey', () => {
  it('decodes base64url without padding', () => {
    expect([...base64UrlToBytes('AQID_-8')]).toEqual([1, 2, 3, 255, 239])
  })

  it('accepts only an uncompressed P-256 point', () => {
    const bytes = base64UrlToBytes(KEY)
    expect(bytes.length).toBe(65)
    expect(isVapidPublicKey(bytes)).toBe(true)
    expect(isVapidPublicKey(base64UrlToBytes('AQID'))).toBe(false)
  })
})

describe('sameKey', () => {
  it('compares bytes; a hidden key counts as the same', () => {
    const expected = new Uint8Array([1, 2, 3])
    expect(sameKey(new Uint8Array([1, 2, 3]).buffer, expected)).toBe(true)
    expect(sameKey(new Uint8Array([1, 2, 4]).buffer, expected)).toBe(false)
    expect(sameKey(new Uint8Array([1, 2]).buffer, expected)).toBe(false)
    expect(sameKey(null, expected)).toBe(true)
  })
})

describe('toDeviceSubscription', () => {
  it('takes the endpoint and keys, and trims the user agent', () => {
    const subscription = {
      toJSON: () => ({ endpoint: 'https://push.test/e', keys: { p256dh: 'p', auth: 'a' } }),
    }
    expect(toDeviceSubscription(subscription, 'x'.repeat(600))).toEqual({
      endpoint: 'https://push.test/e',
      p256dh: 'p',
      auth: 'a',
      userAgent: 'x'.repeat(512),
    })
  })

  it('rejects a subscription without keys', () => {
    expect(() =>
      toDeviceSubscription({ toJSON: () => ({ endpoint: 'https://e' }) }, null),
    ).toThrow()
  })
})

describe('createPushAdapter', () => {
  it('is unsupported without a usable VAPID key', () => {
    expect(createPushAdapter(undefined).getState()).toBe('unsupported')
    expect(createPushAdapter('your-dev-vapid-public-key').getState()).toBe('unsupported')
  })

  it('is unsupported in a browser without push (jsdom)', () => {
    expect(createPushAdapter(KEY).getState()).toBe('unsupported')
  })

  it('reports no subscription and no-ops without a service worker', async () => {
    const adapter = createPushAdapter(KEY)
    await expect(adapter.currentSubscription()).resolves.toBeNull()
    await expect(adapter.removeSubscription()).resolves.toBeNull()
    await expect(adapter.createSubscription()).rejects.toThrow()
    expect(adapter.onOpenUrl(() => {})).toBeTypeOf('function')
  })
})

describe('createPushAdapter with a service worker (stubbed)', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'serviceWorker', original)
    else delete (navigator as { serviceWorker?: unknown }).serviceWorker
  })

  function stubWorker(subscription: unknown) {
    const worker = Object.assign(new EventTarget(), {
      getRegistration: vi.fn(async () => ({
        pushManager: { getSubscription: vi.fn(async () => subscription) },
      })),
    })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
    return worker
  }

  function subscriptionWith(key: Uint8Array) {
    return {
      endpoint: 'https://push.test/e',
      options: { applicationServerKey: key.buffer },
      unsubscribe: vi.fn(async () => true),
      toJSON: () => ({ endpoint: 'https://push.test/e', keys: { p256dh: 'p', auth: 'a' } }),
    }
  }

  it("routes on the worker's open message, only for its type and an app path", () => {
    const worker = stubWorker(null)
    const callback = vi.fn()
    const stop = createPushAdapter(KEY).onOpenUrl(callback)
    const send = (data: unknown) => worker.dispatchEvent(new MessageEvent('message', { data }))
    send({ type: PUSH_OPEN_MESSAGE, url: '/feed/v/1?g=g1' })
    send({ type: 'other', url: '/today' })
    send({ type: PUSH_OPEN_MESSAGE, url: '//evil.example' })
    send(null)
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith('/feed/v/1?g=g1')
    stop()
    send({ type: PUSH_OPEN_MESSAGE, url: '/today' })
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it("refreshes on the worker's pushed message only (Story 6.2)", () => {
    const worker = stubWorker(null)
    const callback = vi.fn()
    const stop = createPushAdapter(KEY).onPushReceived(callback)
    const send = (data: unknown) => worker.dispatchEvent(new MessageEvent('message', { data }))
    send({ type: PUSH_RECEIVED_MESSAGE })
    send({ type: PUSH_OPEN_MESSAGE, url: '/today' })
    send(null)
    expect(callback).toHaveBeenCalledTimes(1)
    stop()
    send({ type: PUSH_RECEIVED_MESSAGE })
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('keeps a subscription made with this key', async () => {
    const subscription = subscriptionWith(base64UrlToBytes(KEY))
    stubWorker(subscription)
    await expect(createPushAdapter(KEY).currentSubscription()).resolves.toMatchObject({
      endpoint: 'https://push.test/e',
    })
    expect(subscription.unsubscribe).not.toHaveBeenCalled()
  })

  it('drops a subscription made with another (rotated) key', async () => {
    const other = base64UrlToBytes(KEY)
    other[64] = 1
    const subscription = subscriptionWith(other)
    stubWorker(subscription)
    await expect(createPushAdapter(KEY).currentSubscription()).resolves.toBeNull()
    expect(subscription.unsubscribe).toHaveBeenCalled()
  })
})
