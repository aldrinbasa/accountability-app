import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { CUSTOM_ACTIVITY_ICON, presetIcon } from '@/domain/activities'
import { backendErrorCode, RATE_LIMITED_COPY } from '@/domain/error-codes'
import {
  changesNote,
  commitmentEditForm,
  isCommitmentEditDirty,
  MY_PLAN_COPY,
  toUpdateCommitmentInput,
  updatedToast,
  type CommitmentDetails,
  type CommitmentEditForm,
  type UpdateCommitmentInput,
  type UpdateCommitmentResult,
} from '@/domain/my-plan'
import {
  DEFAULT_TARGET,
  endDateError,
  formatShortDate,
  lastWeekNote,
  PLAN_COPY,
  SCHEDULE_TYPE_OPTIONS,
  TARGET_MAX,
  TARGET_MIN,
  targetLabel,
  WEEKDAYS,
} from '@/domain/plan'
import {
  reminderNote,
  remindersFailedText,
  remindersFor,
  reminderTimes,
  sameReminderTimes,
  type ReminderEntry,
} from '@/domain/reminders'
import { useCommitment, usePlanPreview, useUpdateCommitment } from '@/data/plan'
import { useMyReminders, useSetReminders } from '@/data/reminders'
import { canRetry, useSaveFlow, type SaveFailure } from '@/data/save-flow'
import { Button } from '@/ui/button'
import { DateField } from '@/ui/date-field'
import { FieldError } from '@/ui/field-error'
import { Icon } from '@/ui/icon'
import { InlineRetry } from '@/ui/inline-retry'
import { SegmentedSwitch } from '@/ui/segmented-switch'
import { Skeleton, SkeletonBar, SkeletonBlock } from '@/ui/skeleton'
import { Stepper } from '@/ui/stepper'
import { showToast } from '@/ui/toast'
import { WeekdaySelector, type WeekdayOption } from '@/ui/weekday-selector'
import type { EndTarget } from '@/features/plan/end-commitment-sheet'
import { reminderEntries } from '@/features/plan/reminder-entries'
import { RemindersField, RemindersLoadFailed } from '@/features/plan/reminders-field'

const WEEKDAY_OPTIONS: readonly WeekdayOption[] = WEEKDAYS.map((day) => ({
  value: day.iso,
  letter: day.letter,
  name: day.name,
}))

/** Why a save did not go through, besides offline and a plain failure (no Retry for this). */
type EditFailure = 'ended'

function failureText(failure: SaveFailure<EditFailure>): string {
  switch (failure) {
    case 'offline':
      return PLAN_COPY.offline
    case 'failed':
      return PLAN_COPY.failed
    case 'ended':
      return MY_PLAN_COPY.wrappedUp
  }
}

export interface CommitmentEditViewProps {
  groupId: string
  commitmentId: string
  /** Start on the Reminders field (opened from My reminders). */
  focusReminders?: boolean
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
  /** "End habit": the host swaps this sheet for the End confirm. */
  onEnd: (commitment: EndTarget) => void
  /** The commitment is gone, ended or ending (the server says it can't be edited). */
  onUnavailable?: () => void
}

/**
 * The Plan sheet in commitment edit mode (Story 2.6), from `get_commitment`: the activity
 * read-only, the schedule type as its one locked segment with "Schedule type can't change while
 * this habit is active. End it and add a new one.", the days or times per week and the end
 * date editable, and the start note "Changes start Mon 23 Nov." with the server's date. Save calls
 * `update_commitment` and shows "Gym changes to 4 times per week from Mon 23 Nov."; the destructive
 * "End habit" link at the bottom opens the End confirm. A commitment the server says can't be
 * edited calls `onUnavailable` and shows "That's already wrapped up." Story 6.4: the Reminders
 * field (from `get_my_reminders`); Save calls `update_commitment` when the schedule changed, then
 * `set_reminders` when the times changed. The form keeps the read it opened with, so a failed
 * reminders save after a saved schedule keeps every input for Retry (the change toast shows as soon
 * as the schedule saved). A failed reminders read leaves the rest of the sheet usable.
 */
export function CommitmentEditView({
  groupId,
  commitmentId,
  focusReminders = false,
  onDirtyChange,
  onSaved,
  onEnd,
  onUnavailable,
}: CommitmentEditViewProps) {
  const commitment = useCommitment(groupId, commitmentId)
  const reminders = useMyReminders()
  // The read the form opened with: a save drops the query (useUpdateCommitment), and the form must
  // not reset while a failed reminders save waits for Retry.
  const held = useRef<CommitmentDetails | undefined>(undefined)
  if (held.current === undefined && commitment.data !== undefined) held.current = commitment.data
  const details = commitment.data ?? held.current
  const unavailable =
    (details !== undefined && !details.canEdit) ||
    (details === undefined &&
      commitment.isError &&
      backendErrorCode(commitment.error) === 'not_found')

  // Reported once per open: the host closes the sheet and tells the member.
  const reported = useRef(false)
  useEffect(() => {
    if (unavailable && !reported.current) {
      reported.current = true
      onUnavailable?.()
    }
  }, [unavailable, onUnavailable])

  if (unavailable) {
    return <InlineRetry>{MY_PLAN_COPY.wrappedUp}</InlineRetry>
  }

  if (details && (reminders.data || reminders.isError)) {
    return (
      <CommitmentEditForm
        groupId={groupId}
        details={held.current ?? details}
        savedTimes={reminders.data ? remindersFor(reminders.data, details.commitmentId) : null}
        onRetryReminders={() => void reminders.refetch()}
        focusReminders={focusReminders}
        onDirtyChange={onDirtyChange}
        onSaved={onSaved}
        onEnd={onEnd}
      />
    )
  }

  if (commitment.isError && !details) {
    return (
      <InlineRetry onRetry={() => void commitment.refetch()} retryLabel={PLAN_COPY.retry}>
        {MY_PLAN_COPY.loadFailed}
      </InlineRetry>
    )
  }

  return (
    <Skeleton>
      <SkeletonBlock>
        <SkeletonBar />
        <SkeletonBar className="w-1/3" />
      </SkeletonBlock>
    </Skeleton>
  )
}

type ErrorKey = 'days' | 'endDate'

interface CommitmentEditFormProps {
  groupId: string
  details: CommitmentDetails
  /** The habit's saved reminder times (null: the member's reminders failed to load). */
  savedTimes: readonly string[] | null
  onRetryReminders: () => void
  focusReminders: boolean
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
  onEnd: (commitment: EndTarget) => void
}

/** What one Save sends: the schedule change (null: unchanged) and the times (null: unchanged). */
interface EditSave {
  plan: UpdateCommitmentInput | null
  times: string[] | null
}

function CommitmentEditForm({
  groupId,
  details,
  savedTimes: openedTimes,
  onRetryReminders,
  focusReminders,
  onDirtyChange,
  onSaved,
  onEnd,
}: CommitmentEditFormProps) {
  const update = useUpdateCommitment(groupId)
  const setReminders = useSetReminders()
  const fixed = details.scheduleType === 'fixed_days'
  const [savedTimes, setSavedTimes] = useState<string[] | null>(() =>
    openedTimes ? [...openedTimes] : null,
  )
  const [remindersLimited, setRemindersLimited] = useState(false)
  const [reminders, setReminderEntries] = useState<ReminderEntry[]>(() =>
    reminderEntries(savedTimes ?? []),
  )
  // The reminders failed to load when the sheet opened and have loaded since: start from them.
  if (savedTimes === null && openedTimes !== null) {
    setSavedTimes([...openedTimes])
    setReminderEntries(reminderEntries(openedTimes))
  }
  // The schedule change this sheet already saved (its input as JSON): Retry after a failed
  // reminders save sends only the reminders, and the form is compared with what was saved.
  const planDone = useRef<string | null>(null)
  // The last failure came from the reminders step (the schedule part, if any, had saved).
  const [remindersOnly, setRemindersOnly] = useState(false)
  const remindersDirty =
    savedTimes !== null &&
    !sameReminderTimes(
      reminders.map((entry) => entry.value),
      savedTimes,
    )

  const [form, setForm] = useState<CommitmentEditForm>(() =>
    commitmentEditForm(details, DEFAULT_TARGET),
  )
  const [shown, setShown] = useState<ReadonlySet<ErrorKey>>(new Set())
  // The server refused the end date; cleared by the next end date change.
  const [serverEndDateError, setServerEndDateError] = useState(false)
  const flow = useSaveFlow<EditSave, UpdateCommitmentResult | null, EditFailure>({
    run: async ({ plan, times }) => {
      let result: UpdateCommitmentResult | null = null
      // Retry resends the same input: a schedule change that already saved is not sent again.
      if (plan !== null && planDone.current !== JSON.stringify(plan)) {
        result = await update.mutateAsync(plan)
        planDone.current = JSON.stringify(plan)
        // Saved even if the reminders fail or the sheet was discarded meanwhile: toast at once
        // (new times alone close the sheet quietly, like a rename).
        showToast(updatedToast(details.activityName, plan, result.changesFrom))
      }
      if (times !== null) {
        await setReminders.mutateAsync({ commitmentId: details.commitmentId, times })
      }
      return result
    },
    onSaved: (_result, _input, live) => {
      // Stays busy while the sheet closes.
      if (live) onSaved()
    },
    onError: (code, { plan }) => {
      setRemindersOnly(
        planDone.current !== null && (plan === null || planDone.current === JSON.stringify(plan)),
      )
      // Story 7.3: more than 10 reminders: a Field error on Reminders.
      if (code === 'rate_limited') {
        setRemindersLimited(true)
        return null
      }
      // not_member: set_reminders after the member left the group (or the habit is gone).
      if (code === 'commitment_ended' || code === 'not_found' || code === 'not_member') {
        return 'ended'
      }
      // invalid_end_date can only come from a schedule change that did not save yet.
      if (
        code !== 'invalid_end_date' ||
        (plan !== null && planDone.current === JSON.stringify(plan))
      ) {
        return 'failed'
      }
      setServerEndDateError(true)
      setShown((prev) => new Set([...prev, 'endDate']))
      focusError('endDate')
      return null
    },
    holdBusyOnSaved: true,
  })
  const { failure, busy } = flow
  const [focusTick, setFocusTick] = useState(0)
  const [focusKey, setFocusKey] = useState<ErrorKey | null>(null)

  const daysRef = useRef<HTMLButtonElement>(null)
  const endDateRef = useRef<HTMLInputElement>(null)

  const ids = useId()
  const scheduleLabelId = `${ids}-schedule`
  const daysLabelId = `${ids}-days`
  const daysErrorId = `${ids}-days-error`
  const targetLabelId = `${ids}-target`

  // Only for the pro-rated last week note; the dates come from get_commitment.
  const preview = usePlanPreview(groupId, fixed ? null : form.target, form.endDate)

  const validation: Partial<Record<ErrorKey, string>> = {}
  if (fixed && form.days.length === 0) validation.days = PLAN_COPY.pickDay
  if (form.endDate !== null && form.endDate < details.minEndDate) {
    validation.endDate = endDateError(details.minEndDate)
  }

  useEffect(() => {
    onDirtyChange(isCommitmentEditDirty(form, details) || remindersDirty)
  }, [form, details, remindersDirty, onDirtyChange])

  useEffect(() => {
    if (focusTick === 0 || focusKey === null) return
    if (focusKey === 'days') daysRef.current?.focus()
    else endDateRef.current?.focus()
  }, [focusTick, focusKey])

  function focusError(key: ErrorKey) {
    setFocusKey(key)
    setFocusTick((tick) => tick + 1)
  }

  /** Applies a change and drops the shown errors it fixed. */
  function change(patch: Partial<CommitmentEditForm>) {
    const next = { ...form, ...patch }
    setForm(next)
    // An edit makes the failed request stale: Retry must not save what the form no longer shows.
    flow.reset()
    const keepServerEndDate = serverEndDateError && !('endDate' in patch)
    if ('endDate' in patch) setServerEndDateError(false)
    setShown((prev) => {
      const kept = [...prev].filter((key) => {
        if (key === 'days') return fixed && next.days.length === 0
        return (next.endDate !== null && next.endDate < details.minEndDate) || keepServerEndDate
      })
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }

  function save(event?: FormEvent) {
    event?.preventDefault()
    if (flow.isBusy()) return
    const keys = (['days', 'endDate'] as const).filter((key) => validation[key] !== undefined)
    if (keys.length > 0) {
      setShown(new Set(keys))
      flow.setFailure(null)
      const first = keys[0]
      if (first) focusError(first)
      return
    }
    const planInput = toUpdateCommitmentInput(details, form)
    // After a saved schedule change, compare with what was saved (a field set back to how it was
    // when the sheet opened is a new change); before, with the read the sheet opened with.
    const planDirty =
      planDone.current !== null
        ? JSON.stringify(planInput) !== planDone.current
        : isCommitmentEditDirty(form, details)
    // Nothing (left) to save.
    if (!planDirty && !remindersDirty) {
      onSaved()
      return
    }
    void flow.send({
      plan: planDirty ? planInput : null,
      times: remindersDirty ? reminderTimes(reminders.map((entry) => entry.value)) : null,
    })
  }

  const daysError = shown.has('days') ? validation.days : undefined
  const endDateText = shown.has('endDate')
    ? (validation.endDate ?? (serverEndDateError ? endDateError(details.minEndDate) : undefined))
    : undefined
  const lastWeek =
    !fixed && preview.data && !preview.isPlaceholderData ? preview.data.lastWeekTarget : null
  const lastWeekHint =
    lastWeek !== null && lastWeek < form.target ? lastWeekNote(lastWeek, form.target) : undefined
  const activityIcon =
    details.presetKey !== null ? presetIcon(details.presetKey) : CUSTOM_ACTIVITY_ICON

  return (
    <form noValidate className="flex flex-col" onSubmit={save}>
      <div className="flex flex-col gap-5 pb-1">
        <div className="flex flex-col gap-2">
          <p className="type-label text-muted">{PLAN_COPY.activity}</p>
          <p className="flex items-center gap-2 type-body text-ink" data-read-only="">
            <Icon icon={activityIcon} size={24} />
            <span>{details.activityName}</span>
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <p id={scheduleLabelId} className="type-label text-muted">
            {PLAN_COPY.schedule}
          </p>
          <SegmentedSwitch
            options={SCHEDULE_TYPE_OPTIONS}
            value={details.scheduleType}
            onChange={() => {}}
            labelledBy={scheduleLabelId}
            locked
            lockedNote={MY_PLAN_COPY.lockNote}
          />
        </div>

        {fixed ? (
          <div className="flex flex-col gap-2">
            <p id={daysLabelId} className="type-label text-muted">
              {PLAN_COPY.days}
            </p>
            <WeekdaySelector
              ref={daysRef}
              days={WEEKDAY_OPTIONS}
              value={form.days}
              onChange={(days) => change({ days })}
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
              onChange={(target) => change({ target })}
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
          min={details.minEndDate}
          onChange={(endDate) => change({ endDate })}
          clearLabel={PLAN_COPY.clearEndDate}
          hint={lastWeekHint}
          error={endDateText}
        />

        <p className="type-meta text-muted" data-start-note="">
          {changesNote(details.changesFrom)}
        </p>

        {savedTimes === null ? (
          <RemindersLoadFailed onRetry={onRetryReminders} />
        ) : (
          <RemindersField
            entries={reminders}
            onChange={(next) => {
              setReminderEntries(next)
              setRemindersLimited(false)
              flow.reset()
            }}
            note={reminderNote({
              kind: 'commitment',
              scheduleType: details.scheduleType,
              target: form.target,
            })}
            autoFocus={focusReminders}
            error={remindersLimited ? RATE_LIMITED_COPY.reminder : undefined}
          />
        )}
      </div>

      <div className="sticky bottom-0 flex flex-col gap-3 bg-card pt-[14px]">
        {failure ? (
          <InlineRetry
            onRetry={canRetry(failure) ? () => void flow.retry() : undefined}
            retryLabel={PLAN_COPY.retry}
          >
            {failure === 'failed' && remindersOnly
              ? remindersFailedText(details.activityName)
              : failureText(failure)}
          </InlineRetry>
        ) : null}
        <Button type="submit" variant="primary" fullWidth busy={busy} busyLabel={PLAN_COPY.saving}>
          {PLAN_COPY.save}
        </Button>
        <Button
          variant="link"
          className="self-center text-miss"
          // Not while a save is in flight (no disabled look in this design: taps are ignored).
          aria-disabled={busy || undefined}
          onClick={() => {
            if (flow.isBusy()) return
            onEnd({ commitmentId: details.commitmentId, name: details.activityName })
          }}
        >
          {MY_PLAN_COPY.endCommitment}
        </Button>
      </div>
    </form>
  )
}
