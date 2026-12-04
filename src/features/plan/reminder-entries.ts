import type { ReminderEntry } from '@/domain/reminders'

let entryKey = 0

/** Fresh Time field entries for saved times (or one empty entry with `null`); keys never repeat. */
export function reminderEntries(times: readonly (string | null)[]): ReminderEntry[] {
  return times.map((value) => {
    entryKey += 1
    return { key: entryKey, value }
  })
}
