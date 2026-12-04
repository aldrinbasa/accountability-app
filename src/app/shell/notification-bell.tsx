import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Bell } from '@phosphor-icons/react'
import { bellLabel } from '@/domain/notifications'
import { NOTIFICATIONS_PATH } from '@/domain/notification-routes'
import { useQueryClient } from '@tanstack/react-query'
import { markInFlight, useUnreadNotificationCount } from '@/data/notifications'
import { IconButton } from '@/ui/icon-button'
import { bellPushState } from '@/app/shell/notifications-history'
import { tabOf } from '@/app/shell/tabs'

/**
 * The bell (Story 6.2, UX-DR14): the top bar's right-hand Icon button on every tab screen. A `miss`
 * dot with a 2px `card` ring while any own row of the last 30 days is unread (all groups); the
 * accessible name carries the count ("Notifications, 3 unread"). Opens `/notifications`: pushed from
 * Today, in place of the tab entry elsewhere (`bellPushState`), so tabs never stack. The count
 * refetches when the bell mounts, when another tab opens (AD-12 "on tab open"; the bell stays mounted
 * across tabs), on app focus and on a push message.
 */
export function NotificationBell() {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const count = useUnreadNotificationCount()
  const unread = count.data ?? 0
  const { refetch } = count
  const tab = tabOf(location.pathname)
  const mounted = useRef(false)

  useEffect(() => {
    // The mount fetches by itself; a later tab change refetches.
    if (!mounted.current) {
      mounted.current = true
      return
    }
    // A row tap's mark refetches the count itself once it lands.
    if (!markInFlight(queryClient)) void refetch()
  }, [tab, refetch, queryClient])

  function open() {
    const { state, replace } = bellPushState(location)
    void navigate({ pathname: NOTIFICATIONS_PATH, search: location.search }, { state, replace })
  }

  return (
    <span className="relative inline-flex" data-component="notification-bell">
      <IconButton icon={Bell} label={bellLabel(unread)} onClick={open} />
      {unread > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[4px] right-[4px] size-[12px] rounded-full border-2 border-card bg-miss"
        />
      ) : null}
    </span>
  )
}
