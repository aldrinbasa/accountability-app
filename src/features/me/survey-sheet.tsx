import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { SURVEY_COPY, type SurveyAnswer } from '@/domain/survey'
import { useOnline } from '@/data/connectivity'
import { useAnswerSurvey, useSurveyStatus } from '@/data/survey'
import { Button } from '@/ui/button'
import { Sheet } from '@/ui/sheet'
import { isSheetOpen } from '@/ui/sheet-history'
import { showToast } from '@/ui/toast'
import { isCameraOpen, subscribeUpdateGuard } from '@/ui/update-guard'

/** The Me heading (the screen's one h1), where focus goes back when the survey closes. */
function meHeading(): HTMLElement | null {
  return document.querySelector<HTMLElement>('h1')
}

/**
 * The 8-week survey on Me (Story 7.5, SM-3, UX-DR58, UX-DR101). On an online Me visit it asks
 * `survey_status` afresh; when due (and no other sheet is open) it opens the one-time "Quick
 * question" Sheet once (never over
 * the camera). The heading takes focus; the three answers are full-width 44 px buttons in
 * a group labelled by the question. Picking one stores it, closes the Sheet and toasts "Thanks.
 * Noted."; any other close (close button, Esc, system back, swipe, scrim) stores `dismissed`, so it
 * never shows again on any device. Offline it is not asked; it waits for the next online visit.
 */
export function SurveyPrompt() {
  const online = useOnline()
  const status = useSurveyStatus(online)
  const answerSurvey = useAnswerSurvey()
  const [open, setOpen] = useState(false)
  const openedRef = useRef(false)
  const questionId = useId()
  // Like the Winner card: never over the live camera (it is not a sheet).
  const cameraOpen = useSyncExternalStore(subscribeUpdateGuard, isCameraOpen)
  const due = online && status.isFetchedAfterMount && status.data?.due === true

  useEffect(() => {
    if (!due || cameraOpen || openedRef.current || isSheetOpen()) return
    openedRef.current = true
    setOpen(true)
  }, [due, cameraOpen])

  function store(answer: SurveyAnswer): Promise<SurveyAnswer> {
    return answerSurvey.mutateAsync(answer)
  }

  function pick(answer: SurveyAnswer) {
    setOpen(false)
    // A failed save stays quiet: the server still says due, so the next online Me visit asks again.
    store(answer).then(
      () => showToast(SURVEY_COPY.thanks),
      () => {},
    )
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setOpen(false)
        store('dismissed').catch(() => {})
      }}
      title={SURVEY_COPY.title}
      initialFocus="title"
      returnFocusTo={meHeading}
    >
      <div className="flex flex-col gap-4 pb-2">
        <p id={questionId} className="type-body">
          {SURVEY_COPY.question}
        </p>
        <div role="group" aria-labelledby={questionId} className="flex flex-col gap-3">
          {SURVEY_COPY.options.map((option) => (
            <Button
              key={option.answer}
              variant="secondary"
              fullWidth
              onClick={() => pick(option.answer)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>
    </Sheet>
  )
}
