import { BackendError } from '@/domain/error-codes'
import type { MyReminder } from '@/domain/reminders'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'
import type { Database } from '@/adapters/supabase/database.types'
import { toBackendError } from '@/adapters/supabase/rpc-error'

/**
 * Reminders (Story 6.4): `get_my_reminders` and the one write, `set_reminders`. Clients never write
 * the table directly. Spread into `supabaseBackendAdapter`.
 */

type ReminderRow = Database['public']['Functions']['get_my_reminders']['Returns'][number]

export function toMyReminder(row: ReminderRow): MyReminder {
  // An unknown kind is a server bug: fail loudly, like the plan mappers.
  if (row.kind !== 'task' && row.kind !== 'commitment') {
    throw new BackendError('unknown', `get_my_reminders returned kind ${row.kind}`)
  }
  return {
    reminderId: row.reminder_id,
    groupId: row.group_id,
    groupName: row.group_name,
    commitmentId: row.commitment_id,
    kind: row.kind,
    presetKey: row.preset_key ?? null,
    title: row.title,
    localTime: row.local_time,
  }
}

export const reminderAdapter: Pick<BackendPort, 'listMyReminders' | 'setReminders'> = {
  async listMyReminders() {
    const { data, error, status } = await supabase.rpc('get_my_reminders')
    if (error) throw toBackendError(error, status)
    return (data ?? []).map(toMyReminder)
  },

  async setReminders(commitmentId, times) {
    const { error, status } = await supabase.rpc('set_reminders', {
      p_commitment_id: commitmentId,
      p_times: [...times],
    })
    if (error) throw toBackendError(error, status)
  },
}
