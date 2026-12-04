import { useLocation, useNavigate } from 'react-router'
import { ArrowLeft, BellSimple, CloudSlash } from '@phosphor-icons/react'
import { GROUP_COPY } from '@/domain/groups'
import { NOTIFICATIONS_COPY, type AppNotification } from '@/domain/notifications'
import { notificationRoute } from '@/domain/notification-routes'
import { useMarkNotificationRead, useNotifications } from '@/data/notifications'
import { useMemberTimeZone } from '@/data/profile'
import { Button } from '@/ui/button'
import { EmptyState } from '@/ui/empty-state'
import { IconButton } from '@/ui/icon-button'
import { useQueryNow } from '@/ui/use-minute-clock'
import { armFocusSwitchNotice } from '@/features/group/focus-switch-notice'
import { NotificationRow } from '@/features/notify/notification-row'
import { NotificationsSkeleton } from '@/features/notify/notifications-skeleton'
import { bellFrom, withoutBellFrom } from '@/app/shell/notifications-history'
import { tabOf, TODAY_PATH } from '@/app/shell/tabs'
import { useTabNavigation } from '@/app/shell/use-tab-navigation'

/**
 * `/notifications` (Story 6.2, FR-35): every notification of the last 30 days across all groups,
 * newest first, 50 at a time ("Show older"). Opening it marks nothing read; tapping a row marks that
 * row read, then opens its route as a tab switch with the row's `?g=` (the shell then says "Switched
 * to {Group}.", shows "You're not in {Group} anymore." for a left group, and the Feed and Winner card
 * say "That's already wrapped up." for a gone target). The 44px back button returns to the tab the
 * bell was opened from (Today when opened cold, e.g. from a push).
 */
export function NotificationsScreen() {
  const location = useLocation()
  const navigate = useNavigate()
  const goToTab = useTabNavigation()
  const query = useNotifications()
  const markRead = useMarkNotificationRead()
  const zone = useMemberTimeZone()
  const now = useQueryNow(query.dataUpdatedAt)

  function back() {
    const from = bellFrom(location.state)
    if (from && from.pathname === TODAY_PATH) {
      void navigate(-1)
      return
    }
    void navigate(from ?? { pathname: TODAY_PATH, search: location.search }, {
      replace: true,
      state: withoutBellFrom(location.state),
    })
  }

  function open(notification: AppNotification) {
    if (notification.readAt === null) markRead.mutate(notification.id)
    const route = notificationRoute(notification)
    const [pathname = TODAY_PATH, query = ''] = route.split('?')
    const tab = tabOf(pathname)
    if (tab === null) return
    armFocusSwitchNotice(notification.groupId)
    goToTab(tab, { pathname, search: query ? `?${query}` : '' })
  }

  const items = query.data?.pages.flatMap((page) => page.items) ?? []

  function body() {
    if (query.data === undefined) {
      if (query.isError) {
        return (
          <EmptyState
            icon={CloudSlash}
            line={GROUP_COPY.loadFailedLine}
            body={GROUP_COPY.loadFailedBody}
            action={{ label: GROUP_COPY.tryAgain, onClick: () => void query.refetch() }}
          />
        )
      }
      return <NotificationsSkeleton />
    }
    if (items.length === 0) {
      return (
        <EmptyState
          icon={BellSimple}
          line={NOTIFICATIONS_COPY.emptyLine}
          body={NOTIFICATIONS_COPY.emptyBody}
        />
      )
    }
    return (
      <>
        <ul className="card flex flex-col p-0" data-component="notifications-list">
          {items.map((notification) => (
            <li key={notification.id} className="border-b-[1.5px] border-line/18 last:border-b-0">
              <NotificationRow notification={notification} zone={zone} now={now} onOpen={open} />
            </li>
          ))}
        </ul>
        {query.hasNextPage ? (
          <Button
            variant="secondary"
            busy={query.isFetchingNextPage}
            busyLabel={NOTIFICATIONS_COPY.loadingOlder}
            onClick={() => void query.fetchNextPage()}
          >
            {NOTIFICATIONS_COPY.showOlder}
          </Button>
        ) : null}
      </>
    )
  }

  return (
    <div className="flex flex-col gap-stack pt-4">
      <div>
        <IconButton icon={ArrowLeft} label={NOTIFICATIONS_COPY.back} onClick={back} />
      </div>
      <h1 tabIndex={-1} className="type-headline">
        {NOTIFICATIONS_COPY.title}
      </h1>
      {body()}
    </div>
  )
}
