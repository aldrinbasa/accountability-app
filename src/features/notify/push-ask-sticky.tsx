import { useEffect, useId, useRef, useState } from 'react'
import { BellRinging } from '@phosphor-icons/react'
import { PUSH_COPY } from '@/domain/push'
import { Button } from '@/ui/button'
import { Icon } from '@/ui/icon'
import { StickyNote } from '@/ui/sticky-note'

/**
 * Whether an element is a form field the member may still be typing or picking in (an input,
 * textarea, select or editable text). Taking focus from one would close an open platform picker.
 */
function isFormField(element: Element | null): boolean {
  if (element === null) return false
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  ) {
    return true
  }
  return element instanceof HTMLElement && element.isContentEditable
}

/**
 * The pre-permission ask (Story 6.1, UX-DR29, UX-DR125): a yellow Sticky note in context, kicker
 * "NOTIFICATIONS", the promise that misses are never pushed, and "Turn on" / "Not now" as
 * buttons on the object. Only "Turn on" leads to the OS prompt. Takes focus when it appears, so a
 * screen reader hears the ask (the control that opened it may be gone), except from a focused form
 * field: the first reminder's Time field opens it on its first change, and taking focus there
 * closed the iOS time picker mid-pick (Epic 6 retro F8). Then a polite live region reads the ask
 * instead. `onTookFocus` tells the flow it took focus, so focus goes back when it closes.
 */
export function PushAskSticky({
  busy,
  onTurnOn,
  onNotNow,
  onTookFocus,
}: {
  busy: boolean
  onTurnOn: () => void
  onNotNow: () => void
  onTookFocus?: () => void
}) {
  const kickerId = useId()
  const bodyId = useId()
  const ref = useRef<HTMLElement>(null)
  // Focus left where it was: a screen reader hears the ask through the live region instead.
  const [announce, setAnnounce] = useState('')
  useEffect(() => {
    if (isFormField(document.activeElement)) {
      // A moment after the region exists: screen readers (VoiceOver above all) often skip a live
      // region that appears with its text already in it.
      const timer = setTimeout(
        () => setAnnounce(`${PUSH_COPY.askKicker}. ${PUSH_COPY.askBody}`),
        150,
      )
      return () => clearTimeout(timer)
    }
    ref.current?.focus()
    onTookFocus?.()
    // Once, when it appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      <p role="status" className="sr-only" data-push-ask-announce="">
        {announce}
      </p>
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
