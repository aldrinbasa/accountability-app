import { useEffect, useId, useRef } from 'react'
import { BellRinging } from '@phosphor-icons/react'
import { PUSH_COPY } from '@/domain/push'
import { Button } from '@/ui/button'
import { Icon } from '@/ui/icon'
import { StickyNote } from '@/ui/sticky-note'

/**
 * The pre-permission ask (Story 6.1, UX-DR29, UX-DR125): a yellow Sticky note in context, kicker
 * "NOTIFICATIONS", the promise that misses are never pushed, and "Turn on" / "Not now" as
 * buttons on the object. Only "Turn on" leads to the OS prompt. Takes focus when it appears, so a
 * screen reader hears the ask (the control that opened it may be gone).
 */
export function PushAskSticky({
  busy,
  onTurnOn,
  onNotNow,
}: {
  busy: boolean
  onTurnOn: () => void
  onNotNow: () => void
}) {
  const kickerId = useId()
  const bodyId = useId()
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={kickerId}
      aria-describedby={bodyId}
      className="px-[6px] outline-none"
      data-component="push-ask"
    >
      <StickyNote tilt="left">
        <p id={kickerId} className="mb-2 flex items-center gap-1.5 type-label text-obj-ink">
          <Icon icon={BellRinging} size={20} />
          <span>{PUSH_COPY.askKicker}</span>
        </p>
        <p id={bodyId} className="type-hand-md">
          {PUSH_COPY.askBody}
        </p>
        <div className="mt-3 flex gap-3">
          <Button
            variant="on-object"
            className="min-w-0 flex-1"
            busy={busy}
            busyLabel={PUSH_COPY.turningOn}
            onClick={onTurnOn}
          >
            {PUSH_COPY.turnOn}
          </Button>
          <Button
            variant="on-object"
            className="min-w-0 flex-1"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onNotNow()
            }}
          >
            {PUSH_COPY.notNow}
          </Button>
        </div>
      </StickyNote>
    </section>
  )
}
