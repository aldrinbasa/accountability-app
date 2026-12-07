import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CUSTOM_ACTIVITY_ICON, presetIcon } from '@/domain/activities'
import { backendErrorCode, errorCopy, RATE_LIMITED_COPY } from '@/domain/error-codes'
import {
  formatShortDate,
  PLAN_COPY,
  TASK_COPY,
  TASK_NAME_MAX,
  taskActivityName,
  taskNameError,
  type TaskDetails,
} from '@/domain/plan'
import {
  reminderNote,
  remindersFailedText,
  remindersFor,
  reminderTimes,
  sameReminderTimes,
  type ReminderEntry,
} from '@/domain/reminders'
import { usePresetActivities } from '@/data/activities'
import { useRenameTask, useTask } from '@/data/plan'
import { useMyReminders, useSetReminders } from '@/data/reminders'
import { canRetry, useSaveFlow, type SaveFailure } from '@/data/save-flow'
import { Button } from '@/ui/button'
import { Icon } from '@/ui/icon'
import { InlineRetry } from '@/ui/inline-retry'
import { Skeleton, SkeletonBar, SkeletonBlock } from '@/ui/skeleton'
import { TextField } from '@/ui/text-field'
import type { DeleteTarget } from '@/features/plan/delete-task-sheet'
import { reminderEntries } from '@/features/plan/reminder-entries'
import { RemindersField, RemindersLoadFailed } from '@/features/plan/reminders-field'

/** Why a rename did not go through, besides offline and a plain failure (no Retry for these). */
type RenameFailure = 'locked' | 'gone'

function failureText(failure: SaveFailure<RenameFailure>): string {
  switch (failure) {
    case 'offline':
      return PLAN_COPY.offline
    case 'failed':
      return PLAN_COPY.failed
    case 'locked':
      return errorCopy('task_locked')
    case 'gone':
      return errorCopy('not_found')
  }
}

export interface TaskEditViewProps {
  groupId: string
  commitmentId: string
  /** Start on the Reminders field (opened from My reminders). */
  focusReminders?: boolean
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
  /** "Delete task": the host swaps this sheet for the delete confirm. */
  onDelete: (task: DeleteTarget) => void
}

/**
 * The Plan sheet in task edit mode (Story 2.4), from `get_task`: activity and deadline read-only,
 * Name editable with Save calling `rename_task` while the server says `can_rename` (else read-only,
 * no Save), and the destructive "Delete task" link only while it says `can_delete` (before the
 * deadline day starts). Story 6.4: while the name can change, the Reminders field too; Save renames
 * when the name changed, then calls `set_reminders` when the times changed.
 */
export function TaskEditView({
  groupId,
  commitmentId,
  focusReminders = false,
  onDirtyChange,
  onSaved,
  onDelete,
}: TaskEditViewProps) {
  const task = useTask(groupId, commitmentId)
  const reminders = useMyReminders()

  if (task.data && (reminders.data || reminders.isError)) {
    return (
      <TaskEditForm
        groupId={groupId}
        task={task.data}
        savedTimes={reminders.data ? remindersFor(reminders.data, task.data.commitmentId) : null}
        onRetryReminders={() => void reminders.refetch()}
        focusReminders={focusReminders}
        onDirtyChange={onDirtyChange}
        onSaved={onSaved}
        onDelete={onDelete}
      />
    )
  }

  if (task.isError) {
    const gone = backendErrorCode(task.error) === 'not_found'
    return (
      <InlineRetry
        onRetry={gone ? undefined : () => void task.refetch()}
        retryLabel={PLAN_COPY.retry}
      >
        {gone ? errorCopy('not_found') : TASK_COPY.loadFailed}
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

interface TaskEditFormProps extends Omit<TaskEditViewProps, 'commitmentId' | 'focusReminders'> {
  task: TaskDetails
  /** The task's saved reminder times (null: the member's reminders failed to load). */
  savedTimes: readonly string[] | null
  onRetryReminders: () => void
  focusReminders: boolean
}

/** What one Save sends: the new name (null: unchanged) and the times (null: unchanged). */
interface TaskSave {
  name: string | null
  times: string[] | null
}

function TaskEditForm({
  groupId,
  task,
  savedTimes: openedTimes,
  onRetryReminders,
  focusReminders,
  onDirtyChange,
  onSaved,
  onDelete,
}: TaskEditFormProps) {
  const presets = usePresetActivities().data ?? []
  const rename = useRenameTask(groupId)
  const setReminders = useSetReminders()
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
  // The name this sheet already saved: Retry after a failed reminders save sends only the reminders.
  const renamed = useRef<string | null>(null)
  // The last failure came from the reminders step after a saved rename: the name it saved.
  const [renamedTo, setRenamedTo] = useState<string | null>(null)
  const remindersDirty =
    savedTimes !== null &&
    !sameReminderTimes(
      reminders.map((entry) => entry.value),
      savedTimes,
    )

  const [name, setName] = useState(task.name)
  const [showNameError, setShowNameError] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const [focusTick, setFocusTick] = useState(0)

  // The server refused the name (invalid_plan); cleared by the next edit.
  const [serverNameError, setServerNameError] = useState(false)
  const flow = useSaveFlow<TaskSave, unknown, RenameFailure>({
    run: async ({ name: trimmed, times }) => {
      if (trimmed !== null && renamed.current !== trimmed) {
        await rename.mutateAsync({ commitmentId: task.commitmentId, name: trimmed })
        renamed.current = trimmed
      }
      if (times !== null) {
        await setReminders.mutateAsync({ commitmentId: task.commitmentId, times })
      }
    },
    onSaved: (_result, _input, live) => {
      if (live) onSaved()
    },
    onError: (code, { name: trimmed }) => {
      setRenamedTo(
        renamed.current !== null && (trimmed === null || renamed.current === trimmed)
          ? renamed.current
          : null,
      )
      // Story 7.3: more than 10 reminders: a Field error on Reminders.
      if (code === 'rate_limited') {
        setRemindersLimited(true)
        return null
      }
      if (code === 'task_locked' || code === 'commitment_ended') return 'locked'
      if (code === 'not_found' || code === 'not_member') return 'gone'
      // invalid_plan can only come from a rename that did not save yet.
      if (code !== 'invalid_plan' || trimmed === null || renamed.current === trimmed)
        return 'failed'
      setShowNameError(true)
      setServerNameError(true)
      setFocusTick((tick) => tick + 1)
      return null
    },
    holdBusyOnSaved: true,
  })
  const { failure, setFailure } = flow
  const nameError = showNameError
    ? (taskNameError(name) ?? (serverNameError ? TASK_COPY.pickName : undefined))
    : undefined

  useEffect(() => {
    onDirtyChange(name !== task.name || remindersDirty)
  }, [name, task.name, remindersDirty, onDirtyChange])

  useEffect(() => {
    if (focusTick > 0) nameRef.current?.focus()
  }, [focusTick])

  function save(event?: FormEvent) {
    event?.preventDefault()
    if (flow.isBusy()) return
    if (taskNameError(name) !== undefined) {
      setShowNameError(true)
      setFailure(null)
      setFocusTick((tick) => tick + 1)
      return
    }
    const trimmed = name.trim()
    const nameDirty = trimmed !== task.name
    // Nothing changed: nothing to save.
    if (!nameDirty && !remindersDirty) {
      onSaved()
      return
    }
    void flow.send({
      name: nameDirty ? trimmed : null,
      times: remindersDirty ? reminderTimes(reminders.map((entry) => entry.value)) : null,
    })
  }

  const activityName = taskActivityName(task, presets)
  const activityIcon = task.presetKey !== null ? presetIcon(task.presetKey) : CUSTOM_ACTIVITY_ICON

  return (
    <form noValidate className="flex flex-col" onSubmit={save}>
      <div className="flex flex-col gap-5 pb-1">
        <div className="flex flex-col gap-2">
          <p className="type-label text-muted">{PLAN_COPY.activity}</p>
          <p className="flex items-center gap-2 type-body text-ink" data-read-only="">
            <Icon icon={activityIcon} size={24} />
            <span>{activityName}</span>
          </p>
        </div>

        {task.canRename ? (
          <TextField
            ref={nameRef}
            label={TASK_COPY.name}
            placeholder={TASK_COPY.namePlaceholder}
            maxLength={TASK_NAME_MAX}
            autoComplete="off"
            aria-required="true"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              flow.reset()
              setServerNameError(false)
            }}
            error={nameError}
          />
        ) : (
          // The session has ended: the name can't change any more (rename_task would refuse).
          <div className="flex flex-col gap-2">
            <p className="type-label text-muted">{TASK_COPY.name}</p>
            <p className="type-body text-ink" data-read-only="">
              {task.name}
            </p>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <p className="type-label text-muted">{TASK_COPY.deadline}</p>
          <p className="type-body text-ink" data-read-only="">
            {formatShortDate(task.deadline)}
          </p>
        </div>

        {task.canRename && savedTimes === null ? (
          <RemindersLoadFailed onRetry={onRetryReminders} />
        ) : task.canRename ? (
          // Only while the session runs: set_reminders refuses a task whose session has ended.
          <RemindersField
            entries={reminders}
            onChange={(next) => {
              setReminderEntries(next)
              setRemindersLimited(false)
              flow.reset()
            }}
            note={reminderNote({ kind: 'task', deadline: task.deadline })}
            error={remindersLimited ? RATE_LIMITED_COPY.reminder : undefined}
            autoFocus={focusReminders}
          />
        ) : null}
      </div>

      <div className="sticky bottom-0 flex flex-col gap-3 bg-card pt-[14px]">
        {failure ? (
          <InlineRetry
            onRetry={canRetry(failure) ? () => void flow.retry() : undefined}
            retryLabel={PLAN_COPY.retry}
          >
            {failure === 'failed' && renamedTo !== null
              ? remindersFailedText(renamedTo)
              : failureText(failure)}
          </InlineRetry>
        ) : null}
        {task.canRename ? (
          <Button
            type="submit"
            variant="primary"
            fullWidth
            busy={flow.busy}
            busyLabel={PLAN_COPY.saving}
          >
            {PLAN_COPY.save}
          </Button>
        ) : null}
        {task.canDelete ? (
          <Button
            variant="link"
            className="self-center text-miss"
            onClick={() => onDelete({ commitmentId: task.commitmentId, name: task.name })}
          >
            {TASK_COPY.deleteTask}
          </Button>
        ) : null}
      </div>
    </form>
  )
}
