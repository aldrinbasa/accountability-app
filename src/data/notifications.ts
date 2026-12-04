import { useEffect, useMemo } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query'
import {
  NOTIFICATIONS_PAGE_SIZE,
  notificationsSince,
  type NotificationCursor,
  type NotificationPage,
} from '@/domain/notifications'
import type { BackendPort } from '@/ports/backend-port'
import { useBackendContext } from '@/data/backend-context-value'
import { boardGroupKey, groupWeekKey } from '@/data/board'
import { feedKey } from '@/data/feed'
import { getStoredFocusedGroup } from '@/data/focused-group'
import { todayKey } from '@/data/plan'
import { usePushPort } from '@/data/push'
import { retryOnline } from '@/data/query-client'

/** `['notifications', 'me']`: the bell list (AD-12 user data); the unread count lives under it. */
export function notificationsKey() {
  return ['notifications', 'me'] as const
}

/** `['notifications', 'me', 'unread']`: the bell's unread count. */
export function unreadNotificationsKey() {
  return [...notificationsKey(), 'unread'] as const
}

export interface NotificationsRepository {
  /** A page of 50, newest first, older than `cursor` when given (last 30 days only). */
  page(cursor: NotificationCursor | null, now: Date): Promise<NotificationPage>
  unreadCount(now: Date): Promise<number>
  markRead(id: string): Promise<string>
}

/** Notification reads and the read mark over `BackendPort` (AD-2). */
export function createNotificationsRepository(backend: BackendPort): NotificationsRepository {
  return {
    async page(cursor, now) {
      const items = await backend.listNotifications({
        since: notificationsSince(now),
        limit: NOTIFICATIONS_PAGE_SIZE,
        ...(cursor ? { before: cursor } : {}),
      })
      const last = items[items.length - 1]
      return {
        items,
        nextCursor:
          items.length === NOTIFICATIONS_PAGE_SIZE && last
            ? { createdAt: last.createdAt, id: last.id }
            : null,
      }
    },
    unreadCount: (now) => backend.countUnreadNotifications(notificationsSince(now)),
    markRead: (id) => backend.markNotificationRead(id),
  }
}

function useRepository(hook: string): NotificationsRepository {
  const { backend } = useBackendContext(hook)
  return useMemo(() => createNotificationsRepository(backend), [backend])
}

/**
 * The Notifications list (Story 6.2): pages of 50, newest first, across all groups. Refetches when
 * the list opens, on app focus and on a push message (`useNotificationsPushRefresh`); retries once.
 */
export function useNotifications() {
  const repository = useRepository('useNotifications')
  return useInfiniteQuery({
    queryKey: notificationsKey(),
    queryFn: ({ pageParam }) => repository.page(pageParam, new Date()),
    initialPageParam: null as NotificationCursor | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    retry: retryOnline(1),
    retryDelay: 500,
  })
}

/**
 * The bell's unread count (own rows, last 30 days, all groups): a head-only count, refetched when
 * the bell mounts or another tab opens (the bell does that), on app focus and on a push message.
 */
export function useUnreadNotificationCount() {
  const repository = useRepository('useUnreadNotificationCount')
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: unreadNotificationsKey(),
    // Not while a row's mark is on its way: an answer from before it lands would bring the dot back
    // (the mark refetches the count when it settles).
    refetchOnMount: () => !markInFlight(queryClient),
    queryFn: () => repository.unreadCount(new Date()),
    refetchOnWindowFocus: () => !markInFlight(queryClient),
    retry: retryOnline(1),
    retryDelay: 500,
  })
}

type ListData = InfiniteData<NotificationPage, NotificationCursor | null>

const MARK_READ_KEY = ['notifications', 'mark-read'] as const

/** A row's read mark is still on its way to the server. */
export function markInFlight(queryClient: QueryClient): boolean {
  return queryClient.isMutating({ mutationKey: MARK_READ_KEY }) > 0
}

/**
 * Marks a row read (a row tap): the list and the count change at once, then the RPC runs; the
 * caller navigates without waiting. A failed mark puts both back; settled either way, they refetch.
 */
export function useMarkNotificationRead() {
  const repository = useRepository('useMarkNotificationRead')
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: MARK_READ_KEY,
    mutationFn: (id: string) => repository.markRead(id),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: notificationsKey() })
      const previousList = queryClient.getQueryData<ListData>(notificationsKey())
      const previousCount = queryClient.getQueryData<number>(unreadNotificationsKey())
      const now = new Date().toISOString()
      let wasUnread = false
      queryClient.setQueryData<ListData>(notificationsKey(), (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.map((item) => {
                  if (item.id !== id || item.readAt !== null) return item
                  wasUnread = true
                  return { ...item, readAt: now }
                }),
              })),
            }
          : data,
      )
      if (wasUnread) {
        queryClient.setQueryData<number>(unreadNotificationsKey(), (count) =>
          count === undefined ? count : Math.max(0, count - 1),
        )
      }
      return { previousList, previousCount }
    },
    // Not marked (the call failed, or the row is gone): the row and the count go back as they were,
    // even when the refetch below fails too. (Offline, the mark waits for the network instead.)
    onError: (_error, _id, context) => {
      if (!context) return
      queryClient.setQueryData(notificationsKey(), context.previousList)
      queryClient.setQueryData(unreadNotificationsKey(), context.previousCount)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationsKey() }),
  })
}

/**
 * A push the service worker showed (Story 6.2, AD-12): refetch the notifications and the focused
 * group's Today, Feed (open votes) and Board. Mounted once, in the app.
 */
export function useNotificationsPushRefresh(): void {
  const push = usePushPort('useNotificationsPushRefresh')
  const queryClient = useQueryClient()
  useEffect(
    () =>
      push.onPushReceived(() => {
        void queryClient.invalidateQueries({ queryKey: notificationsKey() })
        const groupId = getStoredFocusedGroup()
        if (groupId === null) return
        for (const queryKey of [
          todayKey(groupId),
          feedKey(groupId),
          boardGroupKey(groupId),
          groupWeekKey(groupId),
        ]) {
          void queryClient.invalidateQueries({ queryKey })
        }
      }),
    [push, queryClient],
  )
}
