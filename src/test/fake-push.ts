import { vi } from 'vitest'
import type {
  PushDeviceSubscription,
  PushHelpPlatform,
  PushPermission,
  PushState,
} from '@/domain/push'
import type { PushPort } from '@/ports/push-port'

export interface FakePush extends PushPort {
  /** Change the state and tell `onChange` listeners (e.g. the member changed system settings). */
  setState(state: PushState): void
  /** The device's subscription as the fake holds it. */
  subscription: PushDeviceSubscription | null
  /** Route an open window, as the service worker would after a notification tap. */
  openUrl(path: string): void
  /** Tell open windows a push was shown, as the service worker would. */
  pushReceived(): void
}

let endpointCount = 0

export function fakeSubscription(endpoint?: string): PushDeviceSubscription {
  endpointCount += 1
  return {
    endpoint: endpoint ?? `https://push.test/endpoint-${endpointCount}`,
    p256dh: 'p256dh-key',
    auth: 'auth-secret',
    userAgent: 'test-agent',
  }
}

/**
 * An in-memory PushPort. Default state `unsupported`, so screens that do not test push show none
 * of it. `requestPermission` resolves `permission` (default `granted`) and moves the state there.
 */
export function createFakePush(
  options: {
    state?: PushState
    permission?: PushPermission
    subscription?: PushDeviceSubscription | null
    helpPlatform?: PushHelpPlatform
  } = {},
): FakePush {
  let state: PushState = options.state ?? 'unsupported'
  const listeners = new Set<() => void>()
  const openListeners = new Set<(path: string) => void>()
  const pushListeners = new Set<() => void>()
  const fake: FakePush = {
    subscription: options.subscription ?? null,
    getState: vi.fn(() => state),
    onChange: vi.fn((listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }),
    requestPermission: vi.fn(async () => {
      const result = options.permission ?? 'granted'
      state = result
      return result
    }),
    currentSubscription: vi.fn(async () => fake.subscription),
    createSubscription: vi.fn(async () => {
      fake.subscription = fakeSubscription()
      return fake.subscription
    }),
    removeSubscription: vi.fn(async () => {
      const endpoint = fake.subscription?.endpoint ?? null
      fake.subscription = null
      return endpoint
    }),
    helpPlatform: vi.fn(() => options.helpPlatform ?? 'android-browser'),
    onOpenUrl: vi.fn((callback: (path: string) => void) => {
      openListeners.add(callback)
      return () => {
        openListeners.delete(callback)
      }
    }),
    onPushReceived: vi.fn((callback: () => void) => {
      pushListeners.add(callback)
      return () => {
        pushListeners.delete(callback)
      }
    }),
    pushReceived() {
      for (const listener of pushListeners) listener()
    },
    setState(next) {
      state = next
      for (const listener of listeners) listener()
    },
    openUrl(path) {
      for (const listener of openListeners) listener(path)
    },
  }
  return fake
}
