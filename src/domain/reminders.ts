import type { ScheduleType } from '@/domain/activities'
import { shortDayName } from '@/domain/today'

/** One `get_my_reminders` row: a reminder of the member's on an active habit or an open task. */
export interface MyReminder {
  reminderId: string
  groupId: string
  groupName: string
  commitmentId: string
  kind: 'commitment' | 'task'
  /** The activity's preset key (null for a custom activity). */
  presetKey: string | null
  /** The task's name, or the habit's activity name. */
  title: string
  /** Member-local `HH:MM`. */
  localTime: string
}

/** The most reminders one habit or task can have (`set_reminders` raises `rate_limited` above). */
export const REMINDERS_MAX = 10

/** Copy for the Reminders field, My plan and Me > Settings > My reminders (Story 6.4 ACs). */
export const REMINDER_COPY = {
  label: 'Reminders',
  add: 'Add a reminder',
  pickTime: 'Pick a time',
  fixedNote: 'Fires on your days',
  myReminders: 'My reminders',
  empty: 'No reminders yet. Add one from a habit or task.',
  loadFailed: "Couldn't load your reminders. Tap Reload.",
  reload: 'Reload',
} as const

/** What the note under the Reminders field depends on. */
export type ReminderNoteFor =
  | { kind: 'commitment'; scheduleType: ScheduleType; target: number }
  | { kind: 'task'; deadline: string | null }

/**
 * The note under the Reminders field: "Fires on your days" (fixed days), "Fires on days you haven't checked in, until you hit
 * 3" (times per week, with the chosen target) or "Fires daily until done or Sun" (task, with its
 * deadline day; "Fires daily until done" before a deadline is known).
 */
export function reminderNote(note: ReminderNoteFor): string {
  if (note.kind === 'task') {
    return note.deadline
      ? `Fires daily until done or ${shortDayName(note.deadline)}`
      : 'Fires daily until done'
  }
  return note.scheduleType === 'fixed_days'
    ? REMINDER_COPY.fixedNote
    : `Fires on days you haven't checked in, until you hit ${note.target}`
}

/**
 * The Plan sheet's failure line when the habit or task saved but its reminders did not: "Gym is
 * saved, but its reminders aren't. Tap Retry."
 */
export function remindersFailedText(name: string): string {
  return `${name} is saved, but its reminders aren't. Tap Retry.`
}

/** "Remove reminder 07:00" (an empty Time field: "Remove reminder"). */
export function removeReminderLabel(time: string | null): string {
  return time ? `Remove reminder ${time}` : 'Remove reminder'
}

/** "Reminder 1": the accessible name of the n-th Time field. */
export function reminderFieldLabel(index: number): string {
  return `Reminder ${index + 1}`
}

/** `HH:MM` from a time input or the server (`HH:MM` or `HH:MM:SS`); null when it is not a time. */
export function normalizeTime(value: string | null | undefined): string | null {
  if (!value) return null
  const match = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return `${match[1]}:${match[2]}`
}

/** The times a form holds: valid ones only, without duplicates, sorted. */
export function reminderTimes(values: readonly (string | null)[]): string[] {
  const times = new Set<string>()
  for (const value of values) {
    const time = normalizeTime(value)
    if (time) times.add(time)
  }
  return [...times].sort()
}

/** Whether two lists hold the same times (order, duplicates and empty fields ignored). */
export function sameReminderTimes(
  a: readonly (string | null)[],
  b: readonly (string | null)[],
): boolean {
  const left = reminderTimes(a)
  const right = reminderTimes(b)
  return left.length === right.length && left.every((time, i) => time === right[i])
}

/** One habit's or task's saved times, sorted. */
export function remindersFor(list: readonly MyReminder[], commitmentId: string): string[] {
  return reminderTimes(list.filter((r) => r.commitmentId === commitmentId).map((r) => r.localTime))
}

/** A Time field of the Reminders field: a stable key, and its value (`HH:MM`) or null when empty. */
export interface ReminderEntry {
  key: number
  value: string | null
}

/** The My reminders list: per group (server order), per habit or task with its times. */
export interface ReminderGroup {
  groupId: string
  groupName: string
  items: {
    commitmentId: string
    kind: 'commitment' | 'task'
    presetKey: string | null
    title: string
    times: string[]
  }[]
}

/** Groups `get_my_reminders` rows by group, then habit or task, keeping the server's order. */
export function groupReminders(list: readonly MyReminder[]): ReminderGroup[] {
  const groups: ReminderGroup[] = []
  for (const reminder of list) {
    let group = groups.find((g) => g.groupId === reminder.groupId)
    if (!group) {
      group = { groupId: reminder.groupId, groupName: reminder.groupName, items: [] }
      groups.push(group)
    }
    let item = group.items.find((i) => i.commitmentId === reminder.commitmentId)
    if (!item) {
      item = {
        commitmentId: reminder.commitmentId,
        kind: reminder.kind,
        presetKey: reminder.presetKey,
        title: reminder.title,
        times: [],
      }
      group.items.push(item)
    }
    const time = normalizeTime(reminder.localTime)
    if (time && !item.times.includes(time)) item.times.push(time)
  }
  for (const group of groups) for (const item of group.items) item.times.sort()
  return groups
}

/** "07:00, 18:30": a habit's times (My plan meta, My reminders rows). */
export function reminderTimesText(times: readonly string[]): string {
  return times.join(', ')
}

/** "Gym · 07:00, 18:30": a My reminders row. */
export function reminderRowText(title: string, times: readonly string[]): string {
  return `${title} · ${reminderTimesText(times)}`
}

/**
 * The My plan deep link that opens a habit's or task's edit sheet on its Reminders field:
 * `/me/plan/{id}?g={groupId}&focus=reminders` (and `&kind=task` for a task).
 */
export function reminderEditSearch(groupId: string, kind: 'commitment' | 'task'): string {
  const params = new URLSearchParams({ g: groupId })
  if (kind === 'task') params.set('kind', 'task')
  params.set('focus', 'reminders')
  return `?${params.toString()}`
}
