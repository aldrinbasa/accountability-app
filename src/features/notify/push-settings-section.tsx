import { useState } from 'react'
import { BellRinging, CaretRight } from '@phosphor-icons/react'
import { PUSH_COPY, type PushState } from '@/domain/push'
import { Icon } from '@/ui/icon'
import { NotificationToggles } from '@/features/notify/notification-toggles'
import { PushBlockedSheet } from '@/features/notify/push-blocked-sheet'
import { usePushPermission } from '@/features/notify/use-push-permission'

/** States whose row does something on a tap. */
const ACTIONABLE: readonly PushState[] = ['default', 'denied', 'needs_install']

/**
 * Me > Settings "Notifications" (Story 6.1): one row, "Push on this device", with this device's
 * state (On, Off, Blocked, Needs home screen, Not available here). Off runs the shared ask (the
 * Sticky under the row); Blocked opens the system-settings steps; Needs home screen shows the
 * install banner copy. Story 6.8 adds the per-type toggles under it (with the "My reminders" row and
 * the blocked line); turning one on while push is undecided runs the same ask, shown at the end of
 * the section.
 */
export function PushSettingsSection() {
  const { state, requestPushPermission, prompt } = usePushPermission()
  const [blockedOpen, setBlockedOpen] = useState(false)
  const status = PUSH_COPY.status[state]
  const content = (
    <>
      <Icon icon={BellRinging} size={24} />
      <span className="flex-1 type-body">{PUSH_COPY.deviceRow}</span>
      <span className="type-meta text-muted">{status}</span>
    </>
  )

  function open() {
    if (state === 'denied') setBlockedOpen(true)
    else void requestPushPermission()
  }

  return (
    <section className="flex flex-col gap-[10px]">
      <h2 className="type-label text-muted">{PUSH_COPY.sectionHeading}</h2>
      <ul className="card flex flex-col p-0">
        <li>
          {ACTIONABLE.includes(state) ? (
            <button
              type="button"
              aria-label={`${PUSH_COPY.deviceRow}, ${status}`}
              onClick={open}
              className="flex min-h-row-min w-full items-center gap-3 rounded-wob px-3 py-2 text-left text-ink press-overlay"
            >
              {content}
              <Icon icon={CaretRight} size={20} />
            </button>
          ) : (
            <div className="flex min-h-row-min w-full items-center gap-3 px-3 py-2 text-ink">
              {content}
            </div>
          )}
        </li>
      </ul>
      <NotificationToggles pushState={state} requestPushPermission={requestPushPermission} />
      {prompt}
      <PushBlockedSheet open={blockedOpen} onOpenChange={setBlockedOpen} />
    </section>
  )
}
