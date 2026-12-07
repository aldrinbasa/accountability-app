import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { ActivitySelection, ScheduleType } from '@/domain/activities'
import { errorCopy, RATE_LIMITED_COPY } from '@/domain/error-codes'
import { MY_PLAN_COPY } from '@/domain/my-plan'
import {
  reminderNote,
  remindersFailedText,
  reminderTimes,
  type ReminderEntry,
} from '@/domain/reminders'
import {
  addedToast,
  COMMITMENT_ERROR_ORDER,
  DEFAULT_SCHEDULE_TYPE,
  DEFAULT_TARGET,
  formatShortDate,
  hasErrors,
  isCommitmentFormDirty,
  lastWeekNote,
  lockedNote,
  lockedTypeFor,
  otherScheduleType,
  PLAN_COPY,
  PLAN_KIND_OPTIONS,
  SCHEDULE_TYPE_OPTIONS,
  selectionKey,
  selectionName,
  startNote,
  TARGET_MAX,
  TARGET_MIN,
  targetLabel,
  TASK_COPY,
  toAddCommitmentInput,
  validateCommitment,
  WEEKDAYS,
  type AddCommitmentInput,
  type AddCommitmentResult,
  type CommitmentErrors,
  type CommitmentForm,
  type PlanKind,
} from '@/domain/plan'
import { useGroupActivities, usePresetActivities } from '@/data/activities'
import { useAddCommitment, usePlanPreview } from '@/data/plan'
import { useSetReminders } from '@/data/reminders'
import { useSaveFlow, type SaveFailure } from '@/data/save-flow'
import { Button } from '@/ui/button'
import { cn } from '@/ui/lib/utils'
import { DateField } from '@/ui/date-field'
import { FieldError } from '@/ui/field-error'
import { InlineRetry } from '@/ui/inline-retry'
import { SegmentedSwitch } from '@/ui/segmented-switch'
import { Sheet } from '@/ui/sheet'
import { Stepper } from '@/ui/stepper'
import { showToast } from '@/ui/toast'
import { WeekdaySelector, type WeekdayOption } from '@/ui/weekday-selector'
import { ActivityPicker } from '@/features/plan/activity-picker'
import { CommitmentEditView } from '@/features/plan/commitment-edit-view'
import type { DeleteTarget } from '@/features/plan/delete-task-sheet'
import type { EndTarget } from '@/features/plan/end-commitment-sheet'
import type { PlanSheetRequest } from '@/features/plan/plan-sheet-context'
import { RemindersField } from '@/features/plan/reminders-field'
import { TaskEditView } from '@/features/plan/task-edit-view'
import { TaskFormView } from '@/features/plan/task-form-view'

const WEEKDAY_OPTIONS: readonly WeekdayOption[] = WEEKDAYS.map((day) => ({
  value: day.iso,
  letter: day.letter,
  name: day.name,
}))

type ErrorKey = keyof CommitmentErrors

/** Inline retry copy: codes with a field go to the field, so only offline and failed show here. */
function failureText(failure: SaveFailure): string {
  return failure === 'offline' ? PLAN_COPY.offline : PLAN_COPY.failed
}

const EMPTY_FORM: CommitmentForm = {
  activity: null,
  scheduleType: DEFAULT_SCHEDULE_TYPE,
  days: [],
  target: DEFAULT_TARGET,
  endDate: null,
}

export interface PlanSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  /** Add (Habit pre-selected) or edit one item. Default: add. */
  request?: PlanSheetRequest
  /** Where focus goes on close (default: what had focus when the sheet opened). */
  returnFocusTo?: () => HTMLElement | null
  /** Edit mode's "Delete task": the caller swaps this sheet for the delete confirm. */
  onDeleteTask?: (task: DeleteTarget) => void
  /** Habit edit mode's "End habit": the caller swaps this sheet for the End confirm. */
  onEndCommitment?: (commitment: EndTarget) => void
  /** Habit edit mode found the habit gone, ended or ending. */
  onCommitmentUnavailable?: () => void
}

function sheetTitle(request: PlanSheetRequest): string {
  if (request.mode === 'add') return PLAN_COPY.title
  return request.kind === 'task' ? TASK_COPY.editTitle : MY_PLAN_COPY.editTitle
}

/**
 * The Plan sheet (Stories 2.2 and 2.4; DESIGN.md `plan-sheet`, mockups/key-add-plan.html). Title
 * "Add a habit or task", or "Edit task" in task edit mode. In add mode an unlabeled Habit / Task
 * switch sits on top, Habit pre-selected; Habit mode has Activity, Schedule, Days or Times per
 * week, End date (optional) and the start note from `plan_preview`; Task mode has Activity, Name
 * and Deadline. In edit mode ("Edit task" or "Edit habit", Story 2.6) the switch is hidden. Save is
 * coral and pinned to the bottom. Unsaved input asks "Discard this?" on close; focus is trapped
 * and returns to the opener. Every mode has the Reminders field (Story 6.4); Save writes the habit
 * or task first, then its reminders (`set_reminders`). An edit opened from My reminders
 * (`focus: 'reminders'`) starts on that field.
 */
export function PlanSheet({
  open,
  onOpenChange,
  groupId,
  request = { mode: 'add' },
  returnFocusTo,
  onDeleteTask,
  onEndCommitment,
  onCommitmentUnavailable,
}: PlanSheetProps) {
  const [dirty, setDirty] = useState(false)

  function change(next: boolean) {
    if (!next) setDirty(false)
    onOpenChange(next)
  }

  return (
    <Sheet
      open={open}
      onOpenChange={change}
      title={sheetTitle(request)}
      dirty={dirty}
      returnFocusTo={returnFocusTo}
    >
      {/* The sheet unmounts its content when closed, so every open starts from a fresh form. */}
      {request.mode === 'edit' && request.kind === 'commitment' ? (
        <CommitmentEditView
          key={request.commitmentId}
          groupId={groupId}
          commitmentId={request.commitmentId}
          focusReminders={request.focus === 'reminders'}
          onDirtyChange={setDirty}
          onSaved={() => change(false)}
          onEnd={(commitment) => {
            setDirty(false)
            onEndCommitment?.(commitment)
          }}
          onUnavailable={onCommitmentUnavailable}
        />
      ) : request.mode === 'edit' ? (
        <TaskEditView
          key={request.commitmentId}
          groupId={groupId}
          commitmentId={request.commitmentId}
          focusReminders={request.focus === 'reminders'}
          onDirtyChange={setDirty}
          onSaved={() => change(false)}
          onDelete={(task) => {
            setDirty(false)
            onDeleteTask?.(task)
          }}
        />
      ) : (
        <AddPlanView groupId={groupId} onDirtyChange={setDirty} onSaved={() => change(false)} />
      )}
    </Sheet>
  )
}

interface AddPlanViewProps {
  groupId: string
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}

/**
 * Add mode: the Habit / Task switch, then the form of the chosen kind. Both forms stay mounted
 * (the other one hidden), so input survives a switch back and forth; the sheet is dirty when either
 * form is.
 */
function AddPlanView({ groupId, onDirtyChange, onSaved }: AddPlanViewProps) {
  const [kind, setKind] = useState<PlanKind>('commitment')
  const [commitmentDirty, setCommitmentDirty] = useState(false)
  const [taskDirty, setTaskDirty] = useState(false)

  useEffect(() => {
    onDirtyChange(commitmentDirty || taskDirty)
  }, [commitmentDirty, taskDirty, onDirtyChange])

  return (
    <div className="flex flex-col gap-5">
      <SegmentedSwitch
        options={PLAN_KIND_OPTIONS}
        value={kind}
        onChange={setKind}
        label={TASK_COPY.kindLabel}
      />
      <div hidden={kind !== 'commitment'}>
        <CommitmentFormView
          groupId={groupId}
          onDirtyChange={setCommitmentDirty}
          onSaved={onSaved}
        />
      </div>
      <div hidden={kind !== 'task'}>
        <TaskFormView groupId={groupId} onDirtyChange={setTaskDirty} onSaved={onSaved} />
      </div>
    </div>
  )
}

interface CommitmentFormViewProps {
  groupId: string
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}

function CommitmentFormView({ groupId, onDirtyChange, onSaved }: CommitmentFormViewProps) {
  const presets = usePresetActivities().data ?? []
  const groupActivities = useGroupActivities(groupId).data ?? []
  const addCommitment = useAddCommitment(groupId)
  const setReminders = useSetReminders()

  const [form, setForm] = useState<CommitmentForm>(EMPTY_FORM)
  const [reminders, setReminderEntries] = useState<ReminderEntry[]>([])
  // Story 7.3: set_reminders answered rate_limited (more than 10): a Field error on Reminders.
  const [remindersLimited, setRemindersLimited] = useState(false)
  // The habit was added but its reminders failed: Retry and Save only send the reminders, and
  // the habit's fields stay as saved (inert) with a failure line that says so.
  const added = useRef<{ result: AddCommitmentResult; plan: AddCommitmentInput } | null>(null)
  const [savedName, setSavedName] = useState<string | null>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  // Errors shown since the last Save; each one clears as soon as its input is valid.
  const [shown, setShown] = useState<ReadonlySet<ErrorKey>>(new Set())
  // The server refused the end date (no preview to check it against first).
  const [serverEndDateError, setServerEndDateError] = useState(false)
  // The server answered schedule_type_locked for this activity: the type it must be.
  const [serverLock, setServerLock] = useState<{ key: string; type: ScheduleType } | null>(null)
  const flow = useSaveFlow<{ plan: AddCommitmentInput; times: string[] }, AddCommitmentResult>({
    run: async ({ plan, times }) => {
      let result = added.current?.result ?? null
      if (result === null) {
        result = await addCommitment.mutateAsync(plan)
        added.current = { result, plan }
        // The habit exists now: say so at once (even if its reminders fail or the sheet closes).
        const name = selectionName(plan.activity, presets, groupActivities)
        showToast(addedToast(name, result.startsOn))
        setSavedName(name)
      }
      if (times.length > 0) {
        await setReminders.mutateAsync({ commitmentId: result.commitmentId, times })
      }
      return result
    },
    onSaved: (_result, _input, live) => {
      // Stays busy while the sheet closes (the toast showed when the habit saved).
      if (live) onSaved()
    },
    onError: (code, { plan: input }) => {
      if (code === 'rate_limited') {
        setRemindersLimited(true)
        return null
      }
      // Only the reminders failed (the habit is saved): Retry sends them again.
      if (added.current !== null) return 'failed'
      if (code === 'schedule_type_locked') {
        setServerLock({
          key: selectionKey(input.activity) ?? '',
          type: otherScheduleType(input.scheduleType),
        })
        return null
      }
      if (code === 'invalid_end_date') {
        setServerEndDateError(true)
        setShown((prev) => new Set([...prev, 'endDate']))
        focusError('endDate')
        return null
      }
      return 'failed'
    },
    holdBusyOnSaved: true,
  })
  const { failure, busy } = flow
  const [focusTick, setFocusTick] = useState(0)
  const [focusKey, setFocusKey] = useState<ErrorKey | null>(null)

  const activityRef = useRef<HTMLDivElement>(null)
  const daysRef = useRef<HTMLButtonElement>(null)
  const endDateRef = useRef<HTMLInputElement>(null)

  const ids = useId()
  const activityLabelId = `${ids}-activity`
  const activityErrorId = `${ids}-activity-error`
  const scheduleLabelId = `${ids}-schedule`
  const daysLabelId = `${ids}-days`
  const daysErrorId = `${ids}-days-error`
  const targetLabelId = `${ids}-target`

  const key = selectionKey(form.activity)
  const lockedType =
    lockedTypeFor(form.activity, groupActivities) ??
    (serverLock !== null && serverLock.key === key ? serverLock.type : null)
  const scheduleType = lockedType ?? form.scheduleType
  const effective: CommitmentForm = { ...form, scheduleType }

  const preview = usePlanPreview(
    groupId,
    scheduleType === 'times_per_week' ? form.target : null,
    form.endDate,
  )
  const minEndDate = preview.data?.minEndDate ?? null
  const validation = validateCommitment(effective, minEndDate)

  useEffect(() => {
    onDirtyChange(isCommitmentFormDirty(form) || reminders.some((entry) => entry.value !== null))
  }, [form, reminders, onDirtyChange])

  useEffect(() => {
    if (focusTick === 0 || focusKey === null) return
    if (focusKey === 'activity') {
      activityRef.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus()
    } else if (focusKey === 'days') {
      daysRef.current?.focus()
    } else {
      endDateRef.current?.focus()
    }
  }, [focusTick, focusKey])

  /** Applies a change and drops the shown errors it fixed. */
  function update(patch: Partial<CommitmentForm>) {
    const next = { ...form, ...patch }
    setForm(next)
    // An edit makes the failed request stale: Retry must not save what the form no longer shows.
    flow.reset()
    const keepServerEndDate = serverEndDateError && !('endDate' in patch)
    if ('endDate' in patch) setServerEndDateError(false)
    const nextKey = selectionKey(next.activity)
    const nextLocked =
      lockedTypeFor(next.activity, groupActivities) ??
      (serverLock !== null && serverLock.key === nextKey ? serverLock.type : null)
    const nextErrors = validateCommitment(
      { ...next, scheduleType: nextLocked ?? next.scheduleType },
      minEndDate,
    )
    setShown((prev) => {
      const kept = [...prev].filter(
        (k) => nextErrors[k] !== undefined || (k === 'endDate' && keepServerEndDate),
      )
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }

  function focusError(errorKey: ErrorKey) {
    setFocusKey(errorKey)
    setFocusTick((tick) => tick + 1)
  }

  function save(event?: FormEvent) {
    event?.preventDefault()
    if (flow.isBusy()) return
    // The habit is saved (its fields are inert): only the reminders are left to send.
    if (added.current !== null) {
      void flow.send({
        plan: added.current.plan,
        times: reminderTimes(reminders.map((entry) => entry.value)),
      })
      return
    }
    if (hasErrors(validation) || form.activity === null) {
      const keys = COMMITMENT_ERROR_ORDER.filter((k) => validation[k] !== undefined)
      setShown(new Set(keys))
      flow.setFailure(null)
      const first = keys[0]
      if (first) focusError(first)
      return
    }
    void flow.send({
      plan: toAddCommitmentInput(groupId, { ...effective, activity: form.activity }),
      times: reminderTimes(reminders.map((entry) => entry.value)),
    })
  }

  // The fields just went inert: keep keyboard focus in the sheet, on Save.
  useEffect(() => {
    if (savedName !== null) saveRef.current?.focus()
  }, [savedName])

  const activityError = shown.has('activity') ? validation.activity : undefined
  const daysError = shown.has('days') ? validation.days : undefined
  const endDateError = shown.has('endDate')
    ? (validation.endDate ?? (serverEndDateError ? errorCopy('invalid_end_date') : undefined))
    : undefined

  const activityName = selectionName(form.activity, presets, groupActivities)
  const fromServerLock = serverLock !== null && serverLock.key === key
  const lastWeek =
    scheduleType === 'times_per_week' && preview.data && !preview.isPlaceholderData
      ? preview.data.lastWeekTarget
      : null
  const lastWeekHint =
    lastWeek !== null && lastWeek < form.target ? lastWeekNote(lastWeek, form.target) : undefined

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

          <div className="flex flex-col gap-2">
            <p id={scheduleLabelId} className="type-label text-muted">
              {PLAN_COPY.schedule}
            </p>
            <SegmentedSwitch
              options={SCHEDULE_TYPE_OPTIONS}
              value={scheduleType}
              onChange={(type) => update({ scheduleType: type })}
              labelledBy={scheduleLabelId}
              locked={lockedType !== null}
              lockedNote={lockedType !== null ? lockedNote(activityName, lockedType) : undefined}
              announceNote={fromServerLock}
            />
          </div>

          {scheduleType === 'fixed_days' ? (
            <div className="flex flex-col gap-2">
              <p id={daysLabelId} className="type-label text-muted">
                {PLAN_COPY.days}
              </p>
              <WeekdaySelector
                ref={daysRef}
                days={WEEKDAY_OPTIONS}
                value={form.days}
                onChange={(days) => update({ days })}
                labelledBy={daysLabelId}
                describedBy={daysError ? daysErrorId : undefined}
                invalid={daysError !== undefined}
              />
              {daysError ? <FieldError id={daysErrorId}>{daysError}</FieldError> : null}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <p id={targetLabelId} className="type-label text-muted">
                {PLAN_COPY.timesPerWeek}
              </p>
              <Stepper
                value={form.target}
                onChange={(target) => update({ target })}
                min={TARGET_MIN}
                max={TARGET_MAX}
                unit={PLAN_COPY.unit}
                valueLabel={targetLabel}
                decrementLabel={PLAN_COPY.fewer}
                incrementLabel={PLAN_COPY.more}
                labelledBy={targetLabelId}
              />
            </div>
          )}

          <DateField
            ref={endDateRef}
            label={PLAN_COPY.endDate}
            value={form.endDate}
            displayValue={form.endDate ? formatShortDate(form.endDate) : ''}
            emptyText={PLAN_COPY.noEndDate}
            min={minEndDate ?? undefined}
            onChange={(endDate) => update({ endDate })}
            clearLabel={PLAN_COPY.clearEndDate}
            hint={lastWeekHint}
            error={endDateError}
          />
        </div>

        <RemindersField
          entries={reminders}
          onChange={(next) => {
            setReminderEntries(next)
            setRemindersLimited(false)
            flow.reset()
          }}
          note={reminderNote({ kind: 'commitment', scheduleType, target: form.target })}
          error={remindersLimited ? RATE_LIMITED_COPY.reminder : undefined}
        />

        {preview.data ? (
          <p className="type-meta text-muted" data-start-note="">
            {startNote(preview.data.startsOn)}
          </p>
        ) : null}
      </div>

      <div className="sticky bottom-0 flex flex-col gap-3 bg-card pt-[14px]">
        {failure ? (
          <InlineRetry onRetry={() => void flow.retry()} retryLabel={PLAN_COPY.retry}>
            {failure === 'failed' && savedName !== null
              ? remindersFailedText(savedName)
              : failureText(failure)}
          </InlineRetry>
        ) : null}
        <Button
          ref={saveRef}
          type="submit"
          variant="primary"
          fullWidth
          busy={busy}
          busyLabel={PLAN_COPY.saving}
        >
          {PLAN_COPY.save}
        </Button>
      </div>
    </form>
  )
}
