import { useEffect, useId, useRef, useState } from 'react'
import { X } from '@phosphor-icons/react'
import {
  normalizeTime,
  REMINDER_COPY,
  reminderFieldLabel,
  REMINDERS_MAX,
  removeReminderLabel,
  type ReminderEntry,
} from '@/domain/reminders'
import { useMyReminders } from '@/data/reminders'
import { Button } from '@/ui/button'
import { FieldError } from '@/ui/field-error'
import { IconButton } from '@/ui/icon-button'
import { InlineRetry } from '@/ui/inline-retry'
import { TimeField } from '@/ui/time-field'
import { usePushPermission } from '@/features/notify/use-push-permission'
import { reminderEntries } from '@/features/plan/reminder-entries'

/**
 * The Reminders field's place when the member's reminders failed to load: the label and an inline
 * retry. The rest of the edit sheet stays usable (nothing about reminders is sent).
 */
export function RemindersLoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col gap-2" data-component="reminders-field">
      <p className="type-label text-muted">{REMINDER_COPY.label}</p>
      <InlineRetry onRetry={onRetry} retryLabel={REMINDER_COPY.reload}>
        {REMINDER_COPY.loadFailed}
      </InlineRetry>
    </div>
  )
}

export interface RemindersFieldProps {
  entries: readonly ReminderEntry[]
  onChange: (entries: ReminderEntry[]) => void
  /** The note under the field ("Fires on your days", …). */
  note: string
  /** Opened from My reminders: scroll here and focus the first Time field (else "Add a reminder"). */
  autoFocus?: boolean
  /** Story 7.3: a Field error under the field (`set_reminders` answered `rate_limited`). */
  error?: string
}

/**
 * The Plan sheet's Reminders field (Story 6.4, UX-DR59, UX-DR64, UX-DR95): label "Reminders", one
 * Time field per reminder (platform picker, alarm icon) each with a 44px remove button ("Remove
 * reminder 07:00"), an "Add a reminder" link (up to 10), and the note for the schedule type. When
 * the member's first reminder ever gets its first value while push is `default` or `needs_install`,
 * the Story 6.1 pre-permission flow shows here, inside the sheet; the reminder saves whatever its
 * outcome (the form never waits for it).
 */
export function RemindersField({
  entries,
  onChange,
  note,
  autoFocus = false,
  error,
}: RemindersFieldProps) {
  const ids = useId()
  const labelId = `${ids}-label`
  const noteId = `${ids}-note`
  const errorId = `${ids}-error`
  const { state, requestPushPermission, prompt } = usePushPermission()
  const saved = useMyReminders().data
  const asked = useRef(false)
  const inputs = useRef(new Map<number, HTMLInputElement>())
  const addRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // What to focus after the next render: a new Time field, or "Add a reminder" after a remove.
  const [focusTarget, setFocusTarget] = useState<{ key: number | 'add' } | null>(null)

  useEffect(() => {
    if (focusTarget === null) return
    if (focusTarget.key === 'add') addRef.current?.focus()
    else inputs.current.get(focusTarget.key)?.focus()
  }, [focusTarget])

  // Opened on this field: bring it into view and focus it once.
  const focused = useRef(false)
  useEffect(() => {
    if (!autoFocus || focused.current) return
    focused.current = true
    rootRef.current?.scrollIntoView?.({ block: 'center' })
    const first = entries[0]
    if (first) inputs.current.get(first.key)?.focus()
    else addRef.current?.focus()
  }, [autoFocus, entries])

  function setValue(key: number, raw: string | null) {
    const value = normalizeTime(raw)
    const before = entries.find((entry) => entry.key === key)
    const hadAnyValue = entries.some((entry) => entry.value !== null)
    onChange(entries.map((entry) => (entry.key === key ? { ...entry, value } : entry)))
    // The member's first reminder ever: nothing saved anywhere yet, and this is the first value.
    if (
      value !== null &&
      before?.value === null &&
      !hadAnyValue &&
      // Still loading (or failed): treat as none; asking a member who has reminders is harmless.
      (saved === undefined || saved.length === 0) &&
      (state === 'default' || state === 'needs_install') &&
      !asked.current
    ) {
      asked.current = true
      void requestPushPermission()
    }
  }

  function add() {
    if (entries.length >= REMINDERS_MAX) return
    const [entry] = reminderEntries([null])
    if (!entry) return
    onChange([...entries, entry])
    setFocusTarget({ key: entry.key })
  }

  function remove(key: number) {
    onChange(entries.filter((entry) => entry.key !== key))
    setFocusTarget({ key: 'add' })
  }

  return (
    <div ref={rootRef} className="flex flex-col gap-2" data-component="reminders-field">
      <p id={labelId} className="type-label text-muted">
        {REMINDER_COPY.label}
      </p>
      <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2">
        {entries.map((entry, index) => (
          <TimeField
            key={entry.key}
            ref={(node) => {
              if (node) inputs.current.set(entry.key, node)
              else inputs.current.delete(entry.key)
            }}
            label={reminderFieldLabel(index)}
            value={entry.value}
            emptyText={REMINDER_COPY.pickTime}
            onChange={(value) => setValue(entry.key, value)}
            describedBy={error ? `${noteId} ${errorId}` : noteId}
            trailing={
              <IconButton
                icon={X}
                label={removeReminderLabel(entry.value)}
                onClick={() => remove(entry.key)}
              />
            }
          />
        ))}
        {entries.length < REMINDERS_MAX ? (
          <Button ref={addRef} variant="link" className="self-start" onClick={add}>
            {REMINDER_COPY.add}
          </Button>
        ) : null}
      </div>
      <p id={noteId} className="type-meta text-muted" data-reminder-note="">
        {note}
      </p>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
      {prompt}
    </div>
  )
}
