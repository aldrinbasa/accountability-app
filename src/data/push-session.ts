import { useEffect } from 'react'
import type { PushPermission } from '@/domain/push'
import { useAuthSession } from '@/data/auth-session'
import { useBackendContext } from '@/data/backend-context-value'
import { notifyPushChanged, syncPushSubscription, usePushPort, usePushState } from '@/data/push'

/**
 * The push hooks that need the signed-in user (Story 6.1): the subscription sync the app runs on
 * every open, and the permission ask's "Turn on". Kept apart from src/data/push.ts, which
 * auth-session.ts imports for the sign-out clean-up.
 */

/** Runs the sync on app open, when push turns `granted`, and whenever the app comes back. */
export function usePushSubscriptionSync(): void {
  const port = usePushPort('usePushSubscriptionSync')
  const { backend } = useBackendContext('usePushSubscriptionSync')
  const session = useAuthSession()
  const state = usePushState()
  const userId = session.status === 'signed-in' ? session.user.id : null

  useEffect(() => {
    if (!userId || state !== 'granted') return
    const run = () => {
      // Best effort: a failure is retried on the next open.
      syncPushSubscription(port, backend, userId).catch(() => {})
    }
    run()
    return port.onChange(run)
  }, [port, backend, userId, state])
}

// ----- Turn on

export type TurnOnResult = PushPermission | 'failed'

/**
 * The ask's "Turn on" (a tap, so iOS allows the prompt): the OS permission prompt, then on `granted`
 * the subscription is made and saved. `failed`: granted, but subscribing or saving failed (the next
 * app open retries).
 */
export function useTurnOnPush(): () => Promise<TurnOnResult> {
  const port = usePushPort('useTurnOnPush')
  const { backend } = useBackendContext('useTurnOnPush')
  const session = useAuthSession()
  const userId = session.status === 'signed-in' ? session.user.id : null
  return async () => {
    let permission: PushPermission
    try {
      permission = await port.requestPermission()
    } catch {
      permission = 'default'
    } finally {
      notifyPushChanged()
    }
    if (permission !== 'granted') return permission
    if (!userId) return 'failed'
    try {
      await syncPushSubscription(port, backend, userId)
      return 'granted'
    } catch {
      return 'failed'
    }
  }
}
