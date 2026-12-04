import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router'
import { Alarm, CaretRight, Sparkle } from '@phosphor-icons/react'
import { backendErrorCode } from '@/domain/error-codes'
import {
  NOTIFICATION_PREF_TYPES,
  NOTIFICATION_PREFS_COPY,
  prefToastId,
  type NotificationPrefType,
} from '@/domain/notification-prefs'
import type { PushState } from '@/domain/push'
import { REMINDER_COPY } from '@/domain/reminders'
import { isOffline } from '@/data/connectivity'
import { useNotificationPrefs, useSetNotificationPref } from '@/data/notification-prefs'
import { Icon } from '@/ui/icon'
import { InlineRetry } from '@/ui/inline-retry'
import { cn } from '@/ui/lib/utils'
import { Skeleton, SkeletonBar } from '@/ui/skeleton'
import { dismissToast, showToast } from '@/ui/toast'
import { ToggleRow } from '@/ui/toggle-row'
import { pushedFromMeState } from '@/features/me/pushed-from-me'
import { TYPE_ICONS } from '@/features/notify/notification-type-icons'

/** Push states where turning a toggle on runs the Story 6.1 ask (Sticky or install banner). */
const ASK_STATES: readonly PushState[] = ['default', 'needs_install']

/** The thin divider under each toggle row (the bell list's line). */
const ROW_DIVIDER = 'border-b-[1.5px] border-line/18'

export interface NotificationTogglesProps {
  /** This device's push state. */
  pushState: PushState
  /** The shared ask (Story 6.1), run after a toggle turned on saved while push is undecided. */
  requestPushPermission: () => unknown
}

/**
 * Me > Settings notification toggles (Story 6.8, UX-DR81): "19:00 nudge", "Votes to cast", "Vote
 * results", "Someone passed you", "Weekly winner", then the "My reminders" link row, with the meta
 * "Applies to all your groups." under them. A flip shows at once (no confirmation) and saves with
 * `set_notification_pref`; offline it keeps its value with "Couldn't save. You're offline.", any
 * other failure reverts with "Couldn't save. Try again." and Retry (the same value again). Turning
 * one on while push is `default` or `needs_install` runs the ask after the save; with push `denied`
 * a line says these still show in the notifications list.
 */
export function NotificationToggles({
  pushState,
  requestPushPermission,
}: NotificationTogglesProps) {
  const location = useLocation()
  const prefs = useNotificationPrefs()
  const setPref = useSetNotificationPref()
  // The latest ask and push state, for a save that answers after a re-render.
  const latest = useRef({ pushState, requestPushPermission })
  useEffect(() => {
    latest.current = { pushState, requestPushPermission }
  })

  function flip(type: NotificationPrefType, enabled: boolean) {
    const toastId = prefToastId(type)
    // A newer flip drops an older failure's Retry (which would resend the old value).
    dismissToast(toastId)
    if (isOffline()) {
      showToast(NOTIFICATION_PREFS_COPY.offline, { variant: 'error', id: toastId })
      return
    }
    setPref.mutateAsync({ type, enabled }).then(
      () => {
        dismissToast(toastId)
        if (enabled && ASK_STATES.includes(latest.current.pushState)) {
          void latest.current.requestPushPermission()
        }
      },
      (error: unknown) => {
        if (backendErrorCode(error) === 'network') {
          showToast(NOTIFICATION_PREFS_COPY.offline, { variant: 'error', id: toastId })
          return
        }
        showToast(NOTIFICATION_PREFS_COPY.failed, {
          variant: 'error',
          id: toastId,
          action: { label: NOTIFICATION_PREFS_COPY.retry, onClick: () => flip(type, enabled) },
        })
      },
    )
  }

  let toggles
  if (prefs.data) {
    const values = prefs.data
    toggles = NOTIFICATION_PREF_TYPES.map((type) => (
      <li key={type} className={ROW_DIVIDER}>
        <ToggleRow
          icon={TYPE_ICONS[type] ?? Sparkle}
          label={NOTIFICATION_PREFS_COPY.labels[type]}
          checked={values[type]}
          onChange={(next) => flip(type, next)}
        />
      </li>
    ))
  } else if (prefs.isError) {
    toggles = (
      <li className={cn(ROW_DIVIDER, 'p-3')}>
        <InlineRetry onRetry={() => void prefs.refetch()}>
          {NOTIFICATION_PREFS_COPY.loadFailed}
        </InlineRetry>
      </li>
    )
  } else {
    toggles = (
      <li className={ROW_DIVIDER}>
        <Skeleton className="gap-0">
          {NOTIFICATION_PREF_TYPES.map((type) => (
            <div key={type} className="flex min-h-row-min items-center px-3">
              <SkeletonBar />
            </div>
          ))}
        </Skeleton>
      </li>
    )
  }

  return (
    <>
      <ul className="card flex flex-col p-0">
        {toggles}
        <li>
          <Link
            to={{ pathname: '/me/reminders', search: location.search }}
            state={pushedFromMeState(location.state)}
            className="flex min-h-row-min w-full items-center gap-3 rounded-wob px-3 text-ink type-body press-overlay"
          >
            <Icon icon={Alarm} size={24} />
            <span className="flex-1">{REMINDER_COPY.myReminders}</span>
            <Icon icon={CaretRight} size={20} />
          </Link>
        </li>
      </ul>
      <p className="ml-[6px] type-meta text-muted">{NOTIFICATION_PREFS_COPY.allGroups}</p>
      {pushState === 'denied' ? (
        <p className="ml-[6px] type-meta text-muted">{NOTIFICATION_PREFS_COPY.pushBlocked}</p>
      ) : null}
    </>
  )
}
