import { useEffect } from 'react'
import { Outlet, ScrollRestoration, useLocation, type Location } from 'react-router'
import { CloudSlash } from '@phosphor-icons/react'
import { offlineBannerText } from '@/domain/offline'
import { useAuthSession } from '@/data/auth-session'
import { useLastFetchedAt, useOnline } from '@/data/connectivity'
import { useNotificationsPushRefresh } from '@/data/notifications'
import { useMemberTimeZone } from '@/data/profile'
import { Banner } from '@/ui/banner'
import { GroupSwitcher } from '@/features/group/group-switcher'
import { NotInGroupState } from '@/features/group/not-in-group-state'
import { useStaleGroupLink, useSyncFocusedGroup } from '@/features/group/use-focused-group'
import { useFocusSwitchNotice } from '@/features/group/focus-switch-notice'
import { NotificationBell } from '@/app/shell/notification-bell'
import { CameraHost } from '@/app/camera-host'
import { OutboxHost } from '@/app/outbox-host'
import { WinnerHost } from '@/app/winner-host'
import { AppBottomNav } from '@/app/shell/app-bottom-nav'
import { tabOf, type TabPath } from '@/app/shell/tabs'
import { useFinishTodayReturn } from '@/app/shell/use-tab-navigation'
import {
  useColdStartHistory,
  useEscapeToToday,
  useFocusHeadingOnRouteChange,
} from '@/app/shell/use-shell-history'

/** Tabs whose top bar carries the group switcher (a check-in deep link counts as the Feed). */
const SWITCHER_TABS = new Set<TabPath>(['/today', '/feed', '/board'])

/**
 * Scroll positions are kept per history entry, except the Feed's: one per group (`feed?g=…`), so
 * coming back to the tab (tab switches replace entries) restores where the member was.
 */
function scrollKey(location: Location): string {
  return location.pathname === '/feed' ? `feed${location.search}` : location.key
}

/**
 * "Offline · showing what you had at 07:40." under the top bar on every shell screen while the device
 * is offline and some query holds data (time = the newest successful fetch, member zone). Goes once
 * the connection returns; the queries then refetch silently (Story 3.3).
 */
function OfflineBanner() {
  const online = useOnline()
  const lastFetchedAt = useLastFetchedAt()
  const zone = useMemberTimeZone()
  if (online || lastFetchedAt === null) return null
  return (
    <div className="px-gutter pt-2 pb-1">
      <Banner icon={CloudSlash}>{offlineBannerText(lastFetchedAt, zone)}</Banner>
    </div>
  )
}

/**
 * Phone-first shell: one column up to 480px on paper, top safe area (with the group switcher on
 * Today, Feed and Board), content, bottom nav with the lifted Camera button. The document is the
 * scroller; it keeps focused items clear of the nav with `scroll-padding-bottom` (class on <html>),
 * and the content ends with the same clearance. It also keeps `?g=` on the resolved focused group;
 * Today, Feed or Board opened with the `?g=` of a group the member left or was removed from (and
 * not the stored focus) shows "You're not in {Group} anymore." instead (no switcher), and `?g=`
 * stays until "Go to Today". The camera overlay (`CameraHost`) opens over all of it, and the check-in
 * outbox (`OutboxHost`) runs while the shell is mounted. The offline Banner sits in the top bar. The
 * Winner card (`WinnerHost`, Story 4.5) opens by itself once per locked week with winners.
 */
export function AppShell() {
  const { pathname } = useLocation()
  // Trailing slashes still match a route (`/today/`), so compare without them.
  const screenPath = pathname.replace(/\/+$/, '') || '/'
  const session = useAuthSession()
  const shellTab = tabOf(screenPath)
  const withSwitcher = shellTab !== null && SWITCHER_TABS.has(shellTab)
  const stale = useStaleGroupLink(withSwitcher)
  useFinishTodayReturn()
  useSyncFocusedGroup(stale !== null)
  useFocusSwitchNotice(stale !== null)
  // A push the worker showed refetches the bell and the focused group's screens (Story 6.2).
  useNotificationsPushRefresh()
  useColdStartHistory()
  useEscapeToToday()
  useFocusHeadingOnRouteChange()

  useEffect(() => {
    const root = document.documentElement
    root.classList.add('has-bottom-nav')
    return () => root.classList.remove('has-bottom-nav')
  }, [])

  // The shell renders only inside the auth gate, i.e. signed in.
  const userId = session.user?.id ?? ''

  return (
    <OutboxHost key={userId} userId={userId}>
      <CameraHost>
        <div className="mx-auto flex min-h-dvh w-full max-w-content-max flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
          {/* Top bar: pads the top safe area. The group switcher (Today, Feed, Board) on the left,
              the bell (every tab, Story 6.2) on the right. */}
          <header className="paper sticky top-0 z-(--z-top-bar) pt-[env(safe-area-inset-top)]">
            {shellTab !== null ? (
              <div className="flex items-center gap-3 px-gutter pt-2">
                <div className="flex min-w-0 flex-1">
                  {withSwitcher && !stale ? <GroupSwitcher /> : null}
                </div>
                <NotificationBell />
              </div>
            ) : null}
            <OfflineBanner />
          </header>
          <main className="flex flex-1 flex-col px-gutter nav-clearance">
            {stale ? (
              <div className="flex flex-1 flex-col justify-center">
                <NotInGroupState ended={stale} />
              </div>
            ) : (
              <Outlet />
            )}
          </main>
          <AppBottomNav />
          <WinnerHost paused={stale !== null} />
          <ScrollRestoration getKey={scrollKey} />
        </div>
      </CameraHost>
    </OutboxHost>
  )
}
