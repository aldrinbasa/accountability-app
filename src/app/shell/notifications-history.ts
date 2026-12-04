import type { Location } from 'react-router'
import { TODAY_PATH, type TabLocationState } from '@/app/shell/tabs'

/**
 * `/notifications` in the tab history model (Story 6.2): from Today the bell pushes it (marked
 * `fromToday`, like a tab), so back returns to Today; from another tab it replaces that tab's entry,
 * keeping what sits behind it, so tabs never stack. `bellFrom` remembers the tab (path and search)
 * the 44px back button returns to.
 */
export interface NotificationsLocationState extends TabLocationState {
  bellFrom?: { pathname: string; search: string }
}

export function bellPushState(location: Pick<Location, 'pathname' | 'search' | 'state'>): {
  state: NotificationsLocationState
  replace: boolean
} {
  const bellFrom = { pathname: location.pathname, search: location.search }
  if (location.pathname === TODAY_PATH) {
    return { state: { fromToday: true, todaySearch: location.search, bellFrom }, replace: false }
  }
  const behind =
    location.state && typeof location.state === 'object'
      ? (location.state as Record<string, unknown>)
      : {}
  return { state: { ...behind, bellFrom }, replace: true }
}

/** The tab the bell was opened from, or null (a cold start on `/notifications`). */
export function bellFrom(state: unknown): { pathname: string; search: string } | null {
  if (!state || typeof state !== 'object') return null
  const from = (state as NotificationsLocationState).bellFrom
  if (!from || typeof from.pathname !== 'string' || typeof from.search !== 'string') return null
  return from
}

/** The location state with `bellFrom` dropped (what the tab entry held before the bell). */
export function withoutBellFrom(state: unknown): Record<string, unknown> {
  if (!state || typeof state !== 'object') return {}
  const { bellFrom: _ignored, ...rest } = state as Record<string, unknown>
  return rest
}
