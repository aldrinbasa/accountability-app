import { useEffect, useState } from 'react'
import { BellSlash } from '@phosphor-icons/react'
import { PUSH_COPY } from '@/domain/push'
import { dismissPushHint, usePushOffHint } from '@/data/push'
import { Hint } from '@/ui/hint'
import { PushBlockedSheet } from '@/features/notify/push-blocked-sheet'
import { usePushPermission } from '@/features/notify/use-push-permission'

/**
 * Today's push-off Hint (Story 6.1, UX-DR72, FR-35): "Notifications are off. …" when push is blocked,
 * or undecided after a "Not now" to the ask; back at most once a week after its own "Not now".
 * "Turn on" swaps the Hint for the ask in place (`default`), or opens the system-settings steps
 * (`denied`, the OS will not prompt again).
 */
export function PushOffHint() {
  const { state, requestPushPermission, prompt, asking } = usePushPermission()
  // Read once per visit to Today (render stays pure); "Not now" moves it to the dismissal time.
  const [now, setNow] = useState(() => new Date())
  const visible = usePushOffHint(state, now)
  const [blockedOpen, setBlockedOpen] = useState(false)

  // Allowed in system settings while the steps were open: nothing left to explain.
  useEffect(() => {
    if (blockedOpen && state !== 'denied') setBlockedOpen(false)
  }, [blockedOpen, state])

  function notNow() {
    const at = new Date()
    setNow(at)
    dismissPushHint(at)
  }

  async function turnOn() {
    if (state === 'denied') {
      setBlockedOpen(true)
      return
    }
    const outcome = await requestPushPermission()
    // "Not now" on the ask also hides the Hint for the week.
    if (outcome === 'dismissed') notNow()
  }

  return (
    <>
      {asking ? (
        prompt
      ) : visible ? (
        <Hint
          icon={BellSlash}
          actions={[
            { label: PUSH_COPY.turnOn, onClick: () => void turnOn() },
            { label: PUSH_COPY.notNow, onClick: notNow },
          ]}
        >
          {PUSH_COPY.offHint}
        </Hint>
      ) : null}
      <PushBlockedSheet open={blockedOpen} onOpenChange={setBlockedOpen} />
    </>
  )
}
