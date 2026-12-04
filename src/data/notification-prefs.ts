import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  withPref,
  type NotificationPrefType,
  type NotificationPrefs,
} from '@/domain/notification-prefs'
import type { BackendPort } from '@/ports/backend-port'
import { useBackendContext } from '@/data/backend-context-value'
import { retryOnline } from '@/data/query-client'

/** `['notification-prefs', 'me']`: the member's notification prefs (AD-12 user data, every group). */
export function myNotificationPrefsKey() {
  return ['notification-prefs', 'me'] as const
}

export interface NotificationPrefsRepository {
  get(): Promise<NotificationPrefs>
  set(type: NotificationPrefType, enabled: boolean): Promise<boolean>
}

/** Pref reads and the one write over `BackendPort` (AD-2). */
export function createNotificationPrefsRepository(
  backend: BackendPort,
): NotificationPrefsRepository {
  return {
    get: () => backend.getNotificationPrefs(),
    set: (type, enabled) => backend.setNotificationPref(type, enabled),
  }
}

function useNotificationPrefsRepository(hook: string): NotificationPrefsRepository {
  const { backend } = useBackendContext(hook)
  return useMemo(() => createNotificationPrefsRepository(backend), [backend])
}

/** The member's notification prefs (Story 6.8) under `['notification-prefs', 'me']`. Retries once. */
export function useNotificationPrefs() {
  const repository = useNotificationPrefsRepository('useNotificationPrefs')
  return useQuery({
    queryKey: myNotificationPrefsKey(),
    queryFn: () => repository.get(),
    retry: retryOnline(1),
    retryDelay: 500,
  })
}

export interface SetNotificationPrefInput {
  type: NotificationPrefType
  enabled: boolean
}

const SET_PREF_MUTATION_KEY = ['notification-prefs', 'set'] as const

/** Per type: the newest flip's number, the last value the server confirmed, saves still pending. */
interface PrefFlips {
  flip: number
  confirmed: boolean | undefined
  pending: number
}

/**
 * Flip bookkeeping per query client (not per mounted hook), so a save that outlives the Settings
 * screen still knows whether a newer flip of its type was made after a remount.
 */
const prefFlips = new WeakMap<QueryClient, Map<NotificationPrefType, PrefFlips>>()

function flipsOf(queryClient: QueryClient, type: NotificationPrefType): PrefFlips {
  let byType = prefFlips.get(queryClient)
  if (!byType) {
    byType = new Map()
    prefFlips.set(queryClient, byType)
  }
  let entry = byType.get(type)
  if (!entry) {
    entry = { flip: 0, confirmed: undefined, pending: 0 }
    byType.set(type, entry)
  }
  return entry
}

/**
 * Forgets the flip bookkeeping when a session ends (the app calls it with `queryClient.clear()`):
 * a save of the old account that answers later sees a different entry and writes nothing.
 */
export function resetNotificationPrefFlips(queryClient: QueryClient): void {
  prefFlips.delete(queryClient)
}

/**
 * `set_notification_pref`, optimistic: the cached prefs show the new value at once. Only the
 * newest flip of a type writes its answer to the cache: a success stores the saved value, a failure
 * puts back the last value the server confirmed (taken when the first of a run of pending saves
 * started, then updated by each success), so a newer flip is kept and flips of other types are
 * never touched. Saves run one after another (one mutation scope), so the server keeps the newest
 * value; the last one to settle refetches the prefs. `networkMode: 'always'`: a queued save that
 * reaches its turn offline fails (offline toast) instead of pausing the queue. The caller also
 * checks for offline before calling.
 */
export function useSetNotificationPref() {
  const repository = useNotificationPrefsRepository('useSetNotificationPref')
  const queryClient = useQueryClient()
  const key = myNotificationPrefsKey()
  return useMutation({
    mutationKey: SET_PREF_MUTATION_KEY,
    scope: { id: 'notification-prefs' },
    networkMode: 'always',
    mutationFn: ({ type, enabled }: SetNotificationPrefInput) => repository.set(type, enabled),
    onMutate: async ({ type, enabled }) => {
      const entry = flipsOf(queryClient, type)
      if (entry.pending === 0) {
        entry.confirmed = queryClient.getQueryData<NotificationPrefs>(key)?.[type]
      }
      entry.pending += 1
      entry.flip += 1
      const flip = entry.flip
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData<NotificationPrefs>(key)
      if (previous)
        queryClient.setQueryData<NotificationPrefs>(key, withPref(previous, type, enabled))
      return { flip, entry }
    },
    onError: (_error, { type }, context) => {
      const entry = flipsOf(queryClient, type)
      const before = entry.confirmed
      if (!context || context.entry !== entry) return
      if (before === undefined || entry.flip !== context.flip) return
      queryClient.setQueryData<NotificationPrefs>(key, (prefs) =>
        prefs ? withPref(prefs, type, before) : prefs,
      )
    },
    onSuccess: (saved, { type }, context) => {
      const entry = flipsOf(queryClient, type)
      if (context.entry !== entry) return
      entry.confirmed = saved
      if (entry.flip !== context.flip) return
      queryClient.setQueryData<NotificationPrefs>(key, (prefs) =>
        prefs ? withPref(prefs, type, saved) : prefs,
      )
    },
    onSettled: (_data, _error, { type }, context) => {
      const entry = flipsOf(queryClient, type)
      if (context?.entry !== entry) return
      entry.pending = Math.max(0, entry.pending - 1)
      // This save still counts as pending here: refetch only when no other pref save is left.
      if (queryClient.isMutating({ mutationKey: SET_PREF_MUTATION_KEY }) === 1) {
        void queryClient.invalidateQueries({ queryKey: key })
      }
    },
  })
}
