import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { ActivitySelection } from '@/domain/activities'
import { errorCopy, RATE_LIMITED_COPY } from '@/domain/error-codes'
import {
  deadlineOptions,
  hasTaskErrors,
  isTaskFormDirty,
  PLAN_COPY,
  TASK_COPY,
  TASK_ERROR_ORDER,
  TASK_NAME_MAX,
  taskAddedToast,
  toAddTaskInput,
  validateTask,
  type AddTaskInput,
  type AddTaskResult,
  type TaskErrors,
  type TaskForm,
} from '@/domain/plan'
import {
  reminderNote,
  remindersFailedText,
  reminderTimes,
  type ReminderEntry,
} from '@/domain/reminders'
import { useGroupActivities, usePresetActivities } from '@/data/activities'
import { isOffline } from '@/data/connectivity'
import { useAddTask, usePlanPreview } from '@/data/plan'
import { useSetReminders } from '@/data/reminders'
import { useSaveFlow } from '@/data/save-flow'
import { Button } from '@/ui/button'
import { cn } from '@/ui/lib/utils'
import { FieldError } from '@/ui/field-error'
import { InlineRetry } from '@/ui/inline-retry'
import { TextField } from '@/ui/text-field'
import { showToast } from '@/ui/toast'
import { WeekdaySelector } from '@/ui/weekday-selector'
import { ActivityPicker } from '@/features/plan/activity-picker'
import { RemindersField } from '@/features/plan/reminders-field'

type ErrorKey = keyof TaskErrors | 'deadline'

const EMPTY_TASK: TaskForm = { activity: null, name: '', deadline: null }

export interface TaskFormViewProps {
  groupId: string
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}

/**
 * The Plan sheet in Task mode (Story 2.4): Activity, Name (max 40, placeholder "Grocery run") and
 * Deadline, a single-mode Weekday selector of the days from today to Sunday that `plan_preview`
 * gives (default Sunday; "Today" under today's circle), Reminders (Story 6.4), then "Counts this
 * week, starting now." and Save (`add_task`, then `set_reminders`). Field errors, "Saving…", offline
 * and failure work as in Commitment mode.
 */
export function TaskFormView({ groupId, onDirtyChange, onSaved }: TaskFormViewProps) {
  const presets = usePresetActivities().data ?? []
  const groupActivities = useGroupActivities(groupId).data ?? []
  const preview = usePlanPreview(groupId, null, null)
  const addTask = useAddTask(groupId)
  const setReminders = useSetReminders()

  const [form, setForm] = useState<TaskForm>(EMPTY_TASK)
  const [reminders, setReminderEntries] = useState<ReminderEntry[]>([])
  const [remindersLimited, setRemindersLimited] = useState(false)
  // The task was added but its reminders failed: Retry and Save only send the reminders, and the
  // task's fields stay as saved (inert) with a failure line that says so.
  const added = useRef<{ result: AddTaskResult; task: AddTaskInput } | null>(null)
  const [savedName, setSavedName] = useState<string | null>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  // Errors shown since the last Save; each one clears as soon as its input is valid.
  const [shown, setShown] = useState<ReadonlySet<keyof TaskErrors>>(new Set())
  // The server refused the deadline (the member's day moved on); cleared by picking a day.
  const [serverDeadlineError, setServerDeadlineError] = useState(false)
  const flow = useSaveFlow<{ task: AddTaskInput; times: string[] }, AddTaskResult>({
    run: async ({ task, times }) => {
      let result = added.current?.result ?? null
      if (result === null) {
        result = await addTask.mutateAsync(task)
        added.current = { result, task }
        // The task exists now: say so at once (even if its reminders fail or the sheet closes).
        showToast(taskAddedToast(task.name))
        setSavedName(task.name.trim())
      }
      if (times.length > 0) {
        await setReminders.mutateAsync({ commitmentId: result.commitmentId, times })
      }
      return result
    },
    onSaved: (_result, _input, live) => {
      // Stays busy while the sheet closes (the toast showed when the task saved).
      if (live) onSaved()
    },
    onError: (code) => {
      // Story 7.3: more than 10 reminders: a Field error on Reminders.
      if (code === 'rate_limited') {
        setRemindersLimited(true)
        return null
      }
      // Only the reminders failed (the task is saved): Retry sends them again.
      if (added.current !== null) return 'failed'
      if (code !== 'invalid_deadline') return 'failed'
      // The plan refetches (useAddTask), so the days catch up with the member's today.
      setServerDeadlineError(true)
      focusError('deadline')
      return null
    },
    holdBusyOnSaved: true,
  })
  const { failure, setFailure } = flow
  const [focusTick, setFocusTick] = useState(0)
  const [focusKey, setFocusKey] = useState<ErrorKey | null>(null)

  const activityRef = useRef<HTMLDivElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const deadlineRef = useRef<HTMLButtonElement>(null)

  const ids = useId()
  const activityLabelId = `${ids}-activity`
  const activityErrorId = `${ids}-activity-error`
  const deadlineLabelId = `${ids}-deadline`
  const deadlineErrorId = `${ids}-deadline-error`

  const options = preview.data
    ? deadlineOptions(preview.data.memberToday, preview.data.weekEnd)
    : []
  const defaultDeadline = preview.data?.weekEnd ?? null
  // A picked day the server no longer offers (the member's day moved on) is cleared, never swapped
  // for another day: the Deadline Field error asks for a new pick.
  const pickGone =
    form.deadline !== null && options.length > 0 && !options.some((o) => o.date === form.deadline)
  const deadline = form.deadline === null ? defaultDeadline : pickGone ? null : form.deadline
  const deadlineIso = options.find((o) => o.date === deadline)?.iso ?? null
  const validation = validateTask(form)

  useEffect(() => {
    onDirtyChange(
      isTaskFormDirty(form, defaultDeadline) || reminders.some((entry) => entry.value !== null),
    )
  }, [form, defaultDeadline, reminders, onDirtyChange])

  useEffect(() => {
    if (focusTick === 0 || focusKey === null) return
    if (focusKey === 'activity') {
      activityRef.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus()
    } else if (focusKey === 'name') {
      nameRef.current?.focus()
    } else {
      deadlineRef.current?.focus()
    }
  }, [focusTick, focusKey])

  function update(patch: Partial<TaskForm>) {
    const next = { ...form, ...patch }
    setForm(next)
    // An edit makes the failed request stale: Retry must not save what the form no longer shows.
    flow.reset()
    if ('deadline' in patch) setServerDeadlineError(false)
    const nextErrors = validateTask(next)
    setShown((prev) => {
      const kept = [...prev].filter((k) => nextErrors[k] !== undefined)
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }

  function focusError(key: ErrorKey) {
    setFocusKey(key)
    setFocusTick((tick) => tick + 1)
  }

  function save(event?: FormEvent) {
    event?.preventDefault()
    if (flow.isBusy()) return
    // The task is saved (its fields are inert): only the reminders are left to send.
    if (added.current !== null) {
      void flow.send({
        task: added.current.task,
        times: reminderTimes(reminders.map((entry) => entry.value)),
      })
      return
    }
    if (hasTaskErrors(validation) || form.activity === null) {
      const keys = TASK_ERROR_ORDER.filter((k) => validation[k] !== undefined)
      setShown(new Set(keys))
      setFailure(null)
      const first = keys[0]
      if (first) focusError(first)
      return
    }
    if (pickGone) {
      focusError('deadline')
      return
    }
    if (deadline === null) {
      // No days from the server yet: nothing to save against.
      setFailure(isOffline() ? 'offline' : 'failed')
      void preview.refetch()
      return
    }
    void flow.send({
      task: toAddTaskInput(groupId, form.activity, form.name, deadline),
      times: reminderTimes(reminders.map((entry) => entry.value)),
    })
  }

  // The fields just went inert: keep keyboard focus in the sheet, on Save.
  useEffect(() => {
    if (savedName !== null) saveRef.current?.focus()
  }, [savedName])

  function retry() {
    // No request yet when the days had not loaded: Retry runs Save again.
    if (!flow.retry()) save()
  }

  const activityError = shown.has('activity') ? validation.activity : undefined
  const nameError = shown.has('name') ? validation.name : undefined
  const deadlineError = serverDeadlineError || pickGone ? errorCopy('invalid_deadline') : undefined

  return (
    <form noValidate className="flex flex-col" onSubmit={save}>
      <div className="flex flex-col gap-5 pb-1">
        <div
          className={cn('flex flex-col gap-5', savedName !== null && 'opacity-60')}
          inert={savedName !== null}
          data-saved={savedName !== null || undefined}
        >
          <div ref={activityRef} className="flex flex-col gap-2">
            <p id={activityLabelId} className="type-label text-muted">
              {PLAN_COPY.activity}
            </p>
            <ActivityPicker
              presets={presets}
              groupActivities={groupActivities}
              value={form.activity}
              onChange={(activity: ActivitySelection) => update({ activity })}
              labelledBy={activityLabelId}
              describedBy={activityError ? activityErrorId : undefined}
            />
            {activityError ? <FieldError id={activityErrorId}>{activityError}</FieldError> : null}
          </div>

          <TextField
            ref={nameRef}
            label={TASK_COPY.name}
            placeholder={TASK_COPY.namePlaceholder}
            maxLength={TASK_NAME_MAX}
            autoComplete="off"
            aria-required="true"
            value={form.name}
            onChange={(event) => update({ name: event.target.value })}
            error={nameError}
          />

          <div className="flex flex-col gap-2">
            <p id={deadlineLabelId} className="type-label text-muted">
              {TASK_COPY.deadline}
            </p>
            <WeekdaySelector
              ref={deadlineRef}
              mode="single"
              days={options.map((o) => ({
                value: o.iso,
                letter: o.letter,
                name: o.name,
                caption: o.today ? TASK_COPY.today : undefined,
              }))}
              value={deadlineIso}
              onChange={(iso) =>
                update({ deadline: options.find((o) => o.iso === iso)?.date ?? null })
              }
              labelledBy={deadlineLabelId}
              describedBy={deadlineError ? deadlineErrorId : undefined}
              invalid={deadlineError !== undefined}
            />
            {deadlineError ? <FieldError id={deadlineErrorId}>{deadlineError}</FieldError> : null}
          </div>
        </div>

        <RemindersField
          entries={reminders}
          onChange={(next) => {
            setReminderEntries(next)
            setRemindersLimited(false)
            flow.reset()
          }}
          note={reminderNote({ kind: 'task', deadline })}
          error={remindersLimited ? RATE_LIMITED_COPY.reminder : undefined}
        />

        <p className="type-meta text-muted" data-start-note="">
          {TASK_COPY.startNote}
        </p>
      </div>

      <div className="sticky bottom-0 flex flex-col gap-3 bg-card pt-[14px]">
        {failure ? (
          <InlineRetry onRetry={retry} retryLabel={PLAN_COPY.retry}>
            {failure === 'offline'
              ? PLAN_COPY.offline
              : savedName !== null
                ? remindersFailedText(savedName)
                : PLAN_COPY.failed}
          </InlineRetry>
        ) : null}
        <Button
          ref={saveRef}
          type="submit"
          variant="primary"
          fullWidth
          busy={flow.busy}
          busyLabel={PLAN_COPY.saving}
        >
          {PLAN_COPY.save}
        </Button>
      </div>
    </form>
  )
}
