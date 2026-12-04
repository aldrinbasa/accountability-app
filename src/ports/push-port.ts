import type {
  PushDeviceSubscription,
  PushHelpPlatform,
  PushPermission,
  PushState,
} from '@/domain/push'

/**
 * The app's one Web Push contract (Story 6.1, AD-13). Implemented in src/adapters/push, the only
 * code that touches `Notification`, `PushManager` or the service worker's push messages; wired only
 * in src/app/composition.ts. src/data drives it (state, the permission ask, subscription sync).
 */
export interface PushPort {
  /** The push state right now, without asking (src/domain/push.ts `pushStateFrom`). */
  getState(): PushState
  /**
   * Runs `listener` when the state may have changed: the app comes back to the foreground (the
   * member may have changed it in system settings) or the browser reports a permission change.
   * Returns an unsubscribe function.
   */
  onChange(listener: () => void): () => void
  /** `Notification.requestPermission()`. Call only from a tap (iOS needs a user gesture). */
  requestPermission(): Promise<PushPermission>
  /**
   * The device's current subscription, or null. A subscription made with another VAPID key is
   * unsubscribed and reported as null. Never rejects (no service worker: null).
   */
  currentSubscription(): Promise<PushDeviceSubscription | null>
  /** Subscribes (`userVisibleOnly`, this build's VAPID key). Rejects when the browser refuses. */
  createSubscription(): Promise<PushDeviceSubscription>
  /** Unsubscribes the device; resolves with the old endpoint, or null when there was none. */
  removeSubscription(): Promise<string | null>
  /** Which "turn notifications back on" steps fit this device. */
  helpPlatform(): PushHelpPlatform
  /**
   * Runs `callback` with an app path when the service worker asks an open window to route (a tapped
   * notification). Returns an unsubscribe function.
   */
  onOpenUrl(callback: (path: string) => void): () => void
  /**
   * Runs `callback` when the service worker reports that it showed a push (Story 6.2), so the app
   * refetches. Returns an unsubscribe function.
   */
  onPushReceived(callback: () => void): () => void
}
