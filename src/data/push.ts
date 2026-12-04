import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { pushSyncDue, showPushOffHint, type PushHelpPlatform, type PushState } from '@/domain/push'
import type { BackendPort } from '@/ports/backend-port'
import type { PushPort } from '@/ports/push-port'
import { readDevice, resetDeviceMemory, writeDevice } from '@/data/device-storage'

/**
 * Web Push for the app (Story 6.1): the push port from context, the push state, the device-only
 * keys behind the Today push-off Hint, the subscription sync that runs on every app open, the
 * permission ask's "Turn on", and the clean-up before sign-out.
 */

/** `adapters.push` in the app (src/app/app.tsx), a fake in tests (src/test/fake-push.ts). */
export const PushPortContext = createContext<PushPort | null>(null)

export function usePushPort(hook: string): PushPort {
  const port = useContext(PushPortContext)
  if (!port) throw new Error(`${hook} must be used inside <PushPortContext.Provider>`)
  return port
}

// ----- Device-only keys (AD-12). Push permission belongs to the device, so sign-out keeps them.

/** When the member last said "Not now" to the ask (or closed the OS prompt without choosing). */
export const PUSH_ASK_DECLINED_KEY = 'proofy.push.askDeclinedAt'
/** When the member last said "Not now" to Today's push-off Hint. */
export const PUSH_HINT_DISMISSED_KEY = 'proofy.push.hintDismissedAt'
/** The last saved subscription on this device: `{userId, endpoint, at}` (JSON). */
export const PUSH_SYNC_KEY = 'proofy.push.sync'
const PUSH_KEYS = [PUSH_ASK_DECLINED_KEY, PUSH_HINT_DISMISSED_KEY, PUSH_SYNC_KEY]

const listeners = new Set<() => void>()

/** Re-read the push state and keys now (after the OS prompt, a dismissal). */
export function notifyPushChanged(): void {
  for (const listener of listeners) listener()
}

function subscribeLocal(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function declinePushAsk(now: Date = new Date()): void {
  writeDevice(PUSH_ASK_DECLINED_KEY, now.toISOString())
  notifyPushChanged()
}

export function dismissPushHint(now: Date = new Date()): void {
  writeDevice(PUSH_HINT_DISMISSED_KEY, now.toISOString())
  notifyPushChanged()
}

interface PushSyncRecord {
  userId: string
  endpoint: string
  at: string
}

function readSyncRecord(): PushSyncRecord | null {
  const raw = readDevice(PUSH_SYNC_KEY)
  if (raw === null) return null
  try {
    const value = JSON.parse(raw) as Partial<PushSyncRecord> | null
    if (
      typeof value?.userId === 'string' &&
      typeof value.endpoint === 'string' &&
      typeof value.at === 'string'
    ) {
      return { userId: value.userId, endpoint: value.endpoint, at: value.at }
    }
  } catch {
    // Unreadable: treated as never saved.
  }
  return null
}

function writeSyncRecord(record: PushSyncRecord | null): void {
  writeDevice(PUSH_SYNC_KEY, record ? JSON.stringify(record) : null)
}

/** Tests only: forget the in-memory fallback of the push keys. */
export function resetPushMemory(): void {
  resetDeviceMemory((key) => PUSH_KEYS.includes(key))
  queue = Promise.resolve()
  pendingSync = null
  signingOut = false
}

// ----- State

/** The push state; re-renders when the app returns to the foreground or the permission changes. */
export function usePushState(): PushState {
  const port = usePushPort('usePushState')
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const stopPort = port.onChange(listener)
      const stopLocal = subscribeLocal(listener)
      return () => {
        stopPort()
        stopLocal()
      }
    },
    [port],
  )
  return useSyncExternalStore(subscribe, () => port.getState())
}

/** Which "turn notifications back on" steps fit this device. */
export function usePushHelpPlatform(): PushHelpPlatform {
  return usePushPort('usePushHelpPlatform').helpPlatform()
}

interface PushKeys {
  askDeclinedAt: string | null
  hintDismissedAt: string | null
}

let cachedKeys: PushKeys | null = null

function readKeys(): PushKeys {
  const next = {
    askDeclinedAt: readDevice(PUSH_ASK_DECLINED_KEY),
    hintDismissedAt: readDevice(PUSH_HINT_DISMISSED_KEY),
  }
  if (
    cachedKeys &&
    cachedKeys.askDeclinedAt === next.askDeclinedAt &&
    cachedKeys.hintDismissedAt === next.hintDismissedAt
  ) {
    return cachedKeys
  }
  cachedKeys = next
  return next
}

/**
 * Today's push-off Hint (Story 6.1): visible when push is blocked, or undecided after a "Not now" to
 * the ask, and not dismissed in the last 7 days. `now` is the caller's clock, read once per visit.
 */
export function usePushOffHint(state: PushState, now: Date): boolean {
  const keys = useSyncExternalStore(subscribeLocal, readKeys)
  return showPushOffHint({ push: state, ...keys }, now)
}

// ----- Subscription sync, sign-out clean-up and session-end drop
//
// Every operation on the device subscription runs through one queue, so a sync, the sign-out
// clean-up and the session-end drop never interleave. `generation` goes up when a session starts
// ending (Sign out, or any other end); an operation queued in an older generation stops before its
// next step, so nothing acts for a session that is over. Each queued operation is capped, so a hung
// request never blocks the queue for good.

/** A queued operation holds the queue at most this long. */
const QUEUE_STEP_TIMEOUT_MS = 15_000

let queue: Promise<unknown> = Promise.resolve()
let generation = 0
/** Between Sign out's clean-up and the end of `backend.signOut()`: no new sync starts. */
let signingOut = false
let pendingSync: { userId: string; generation: number; run: Promise<SyncResult> } | null = null

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

function enqueue<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  const run = queue
    .catch(() => null)
    .then(() => withTimeout(operation(), QUEUE_STEP_TIMEOUT_MS, fallback))
  queue = run.catch(() => null)
  return run
}

export type SyncResult = 'skipped' | 'unchanged' | 'saved'

/** Thrown inside a sync whose session ended; the sync then reports `skipped`. */
class SessionEnded extends Error {}

async function runSync(
  port: PushPort,
  backend: BackendPort,
  userId: string,
  now: Date,
  startedIn: number,
): Promise<SyncResult> {
  const live = () => {
    if (startedIn !== generation) throw new SessionEnded()
  }
  try {
    live()
    if (port.getState() !== 'granted') return 'skipped'
    const record = readSyncRecord()
    let subscription = await port.currentSubscription()
    live()
    if (subscription && record && record.userId !== userId) {
      // Another account's subscription is still on this device (it never signed out here): replace
      // it, so that account's saved row points at a dead endpoint and its pushes never land here.
      await port.removeSubscription().catch(() => null)
      subscription = null
    }
    // Missing (never made, or the browser dropped it, as iOS can): make one.
    subscription ??= await port.createSubscription()
    live()
    const sameUser = record?.userId === userId
    if (sameUser && record.endpoint === subscription.endpoint && !pushSyncDue(record.at, now)) {
      return 'unchanged'
    }
    if (sameUser && record.endpoint !== subscription.endpoint) {
      // The endpoint changed: the old row goes, the new one replaces it.
      await backend.deletePushSubscription(record.endpoint).catch(() => {})
    }
    live()
    let saved = await backend.savePushSubscription(subscription)
    if (saved === 'taken') {
      // Saved for another account (no record of it here): a fresh subscription, once.
      live()
      await port.removeSubscription().catch(() => null)
      subscription = await port.createSubscription()
      live()
      saved = await backend.savePushSubscription(subscription)
      if (saved === 'taken') throw new Error('Push endpoint is saved for another account')
    }
    live()
    writeSyncRecord({ userId, endpoint: subscription.endpoint, at: now.toISOString() })
    return 'saved'
  } catch (error) {
    if (error instanceof SessionEnded) return 'skipped'
    throw error
  }
}

/**
 * Keeps this device's subscription saved for `userId` while push is `granted`: re-creates a missing
 * one, replaces a changed endpoint's row, and refreshes the row at most once a day (the database
 * stamps `last_seen_at`). Queued: a call for the same user in the same session joins the waiting
 * or running sync; nothing starts while Sign out is cleaning up.
 */
export function syncPushSubscription(
  port: PushPort,
  backend: BackendPort,
  userId: string,
  now: Date = new Date(),
): Promise<SyncResult> {
  if (signingOut) return Promise.resolve('skipped')
  if (pendingSync && pendingSync.userId === userId && pendingSync.generation === generation) {
    return pendingSync.run
  }
  const startedIn = generation
  const entry: { userId: string; generation: number; run: Promise<SyncResult> } = {
    userId,
    generation: startedIn,
    run: Promise.resolve('skipped'),
  }
  entry.run = enqueue(
    () => runSync(port, backend, userId, now, startedIn),
    'skipped' as SyncResult,
  ).finally(() => {
    // Cleared before callers see the result, so a later call starts a fresh sync.
    if (pendingSync === entry) pendingSync = null
  })
  pendingSync = entry
  const run = entry.run
  return run
}

/** Push never holds up sign-out for longer than this. */
export const PUSH_SIGN_OUT_TIMEOUT_MS = 3000

/**
 * Before the session ends (Story 6.1): at once (not behind a running sync), the browser subscription
 * is dropped first (local and quick, so no push for this account lands here even if the network hangs), then
 * this device's rows are deleted while the session can still do it: the current endpoint and the
 * one last saved here (the browser may have dropped it already). Best effort and capped, so
 * sign-out never waits long or fails over push. Call `finishPushSignOut()` once sign-out is done.
 */
export async function clearPushForSignOut(
  port: PushPort,
  backend: BackendPort,
  timeoutMs: number = PUSH_SIGN_OUT_TIMEOUT_MS,
): Promise<void> {
  generation += 1
  signingOut = true
  const mine = generation
  // Not queued: a stuck sync must not delay the removal (the bump stops it at its next step).
  const work = (async () => {
    const record = readSyncRecord()
    const current = await port.currentSubscription()
    // Stalled past the cap and the session is over: the session-end drop owns the removal now.
    if (mine !== generation) return
    await port.removeSubscription().catch(() => null)
    const endpoints = new Set([current?.endpoint, record?.endpoint].filter(Boolean) as string[])
    if (mine !== generation) return
    await Promise.all(
      [...endpoints].map((endpoint) => backend.deletePushSubscription(endpoint).catch(() => {})),
    )
  })().catch(() => {})
  try {
    await withTimeout(work, timeoutMs, undefined)
  } finally {
    writeSyncRecord(null)
  }
}

/** Sign-out finished (or failed): syncs may run again. */
export function finishPushSignOut(): void {
  signingOut = false
}

/**
 * A session that ended without the Sign out button (expiry, sign-out in another tab, another
 * account signing in), and after Sign out too: the row can no longer be deleted, but the browser
 * subscription is dropped (after any running operation) so the old account's pushes stop landing
 * here; its row then points at a dead endpoint, which push-send removes. The record stays, so the
 * same account signing back in replaces its old row.
 */
export function dropPushOnSessionEnd(port: PushPort): void {
  generation += 1
  // At once, and again behind any running operation (which may still create one).
  void port.removeSubscription().catch(() => null)
  void enqueue(() => port.removeSubscription().catch(() => null), null)
}
