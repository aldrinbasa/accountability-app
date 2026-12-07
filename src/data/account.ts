import { useCallback } from 'react'
import { clearAccountDeviceState } from '@/data/account-device-state'
import { useAuthActions, useAuthSession } from '@/data/auth-session'
import { useBackendContext } from '@/data/backend-context-value'
import { useCheckinOutbox } from '@/data/checkin-outbox'
import { removePersistedQueryCache } from '@/data/query-persistence'

/** What an account deletion runs, in order (injected so the order is testable). */
export interface AccountDeletionSteps {
  /** `delete_account`. A failure stops everything: nothing local is cleared. */
  deleteAccount(): Promise<void>
  /** The user's saved query cache on this device. */
  clearPersistedCache(): Promise<void>
  /** The user's check-in outbox (photos still waiting to send). */
  clearOutbox(): Promise<void>
  /** The device-only state of the account (focused group, last-seen counts and ranks, hints). */
  clearDeviceState(): void
  signOut(options?: { scope?: 'local' | 'global' }): Promise<void>
  /** Last resort when no sign-out went through: the app treats the session as ended. */
  endLocalSession(): void
}

/**
 * Deletes the account, then clears this device for it (AD-12): the saved query cache, the outbox
 * and the device-only state, then signs out of every session (`global`; a failure there falls back
 * to this device only, since the account is already gone). The in-memory query cache is cleared
 * by the app's sign-out handler, so no screen refetches for a deleted profile before the session
 * ends. Local clean-up failures never undo the deletion.
 */
/** A global sign-out that hangs this long falls back to this device only. */
export const GLOBAL_SIGN_OUT_TIMEOUT_MS = 5_000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

export async function runAccountDeletion(
  steps: AccountDeletionSteps,
  globalTimeoutMs: number = GLOBAL_SIGN_OUT_TIMEOUT_MS,
): Promise<void> {
  await steps.deleteAccount()
  await steps.clearPersistedCache().catch(() => {})
  await steps.clearOutbox().catch(() => {})
  try {
    steps.clearDeviceState()
  } catch {
    // Storage unavailable: nothing more to clear.
  }
  try {
    await withTimeout(steps.signOut({ scope: 'global' }), globalTimeoutMs)
  } catch {
    await withTimeout(steps.signOut(), globalTimeoutMs).catch(() => steps.endLocalSession())
  }
}

/** Story 7.2: deletes the signed-in account and clears this device for it. */
export function useDeleteAccount(): () => Promise<void> {
  const { backend, session } = useBackendContext('useDeleteAccount')
  const userId = useAuthSession().user?.id ?? null
  const outbox = useCheckinOutbox('useDeleteAccount')
  const { signOut } = useAuthActions()
  return useCallback(
    () =>
      runAccountDeletion({
        deleteAccount: () => backend.deleteAccount(),
        clearPersistedCache: () => (userId ? removePersistedQueryCache(userId) : Promise.resolve()),
        clearOutbox: () => outbox.clear(),
        clearDeviceState: clearAccountDeviceState,
        signOut,
        endLocalSession: () => session.setUser(null),
      }),
    [backend, session, userId, outbox, signOut],
  )
}
