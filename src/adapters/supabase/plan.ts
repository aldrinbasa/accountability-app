import { isScheduleType } from '@/domain/activities'
import { BackendError } from '@/domain/error-codes'
import {
  isCommitmentState,
  isMyPlanSection,
  isMyPlanState,
  type CommitmentDetails,
  type MyPlanItem,
  type UpdateCommitmentInput,
} from '@/domain/my-plan'
import type { AddCommitmentInput, AddTaskInput, PlanPreview, TaskDetails } from '@/domain/plan'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'
import type { Database } from '@/adapters/supabase/database.types'
import { toBackendError } from '@/adapters/supabase/rpc-error'

/**
 * The plan area (Stories 2.2, 2.4, 2.6): plan preview, add a habit or task, a task's read, rename
 * and delete, My plan, a habit's read, edit and end. Moved out of backend-adapter.ts in Story 6.4
 * (Epic 5 retro A5). Spread into `supabaseBackendAdapter`.
 */

type PlanPreviewRow = Database['public']['Functions']['plan_preview']['Returns'][number]

/** The `plan_preview` row as a domain preview (dates stay `YYYY-MM-DD` strings). */
export function toPlanPreview(row: PlanPreviewRow): PlanPreview {
  return {
    memberToday: row.member_today,
    weekStart: row.week_start,
    weekEnd: row.week_end,
    startsOn: row.starts_on,
    minEndDate: row.min_end_date,
    lastWeekTarget: row.last_week_target ?? null,
  }
}

/** `add_commitment` arguments: only the fields that apply are sent (the rest default to null). */
export function toAddCommitmentArgs(input: AddCommitmentInput) {
  const { activity } = input
  return {
    p_group_id: input.groupId,
    ...(activity.kind === 'preset' ? { p_preset_key: activity.presetKey } : {}),
    ...(activity.kind === 'group' ? { p_group_activity_id: activity.groupActivityId } : {}),
    ...(activity.kind === 'custom' ? { p_custom_name: activity.name } : {}),
    p_schedule_type: input.scheduleType,
    ...(input.days !== null ? { p_days: input.days } : {}),
    ...(input.target !== null ? { p_target: input.target } : {}),
    ...(input.endDate !== null ? { p_end_date: input.endDate } : {}),
  }
}

/** `add_task` arguments: the one activity field that applies, the name and the deadline. */
export function toAddTaskArgs(input: AddTaskInput) {
  const { activity } = input
  return {
    p_group_id: input.groupId,
    ...(activity.kind === 'preset' ? { p_preset_key: activity.presetKey } : {}),
    ...(activity.kind === 'group' ? { p_group_activity_id: activity.groupActivityId } : {}),
    ...(activity.kind === 'custom' ? { p_custom_name: activity.name } : {}),
    p_name: input.name,
    p_deadline: input.deadline,
  }
}

type TaskRow = Database['public']['Functions']['get_task']['Returns'][number]

/** The `get_task` row as domain task details (the generated type misses the nullable columns). */
export function toTaskDetails(row: TaskRow): TaskDetails {
  return {
    commitmentId: row.commitment_id,
    groupId: row.group_id,
    presetKey: row.preset_key ?? null,
    customName: row.custom_name ?? null,
    name: row.name,
    deadline: row.deadline,
    canDelete: row.can_delete,
    canRename: row.can_rename,
  }
}

type MyPlanRow = Database['public']['Functions']['get_my_plan']['Returns'][number]

/**
 * `get_my_plan` rows as domain items, in the server's order. The generated type misses the
 * nullable columns. An unknown section, state, kind or schedule type is a server bug: fail loudly.
 */
export function toMyPlanItems(rows: readonly MyPlanRow[]): MyPlanItem[] {
  return rows.map((row) => {
    const scheduleType = row.schedule_type ?? null
    if (!isMyPlanSection(row.section)) {
      throw new BackendError('unknown', `plan item ${row.commitment_id} has section ${row.section}`)
    }
    if (!isMyPlanState(row.state)) {
      throw new BackendError('unknown', `plan item ${row.commitment_id} has state ${row.state}`)
    }
    if (row.kind !== 'commitment' && row.kind !== 'task') {
      throw new BackendError('unknown', `plan item ${row.commitment_id} has kind ${row.kind}`)
    }
    if (scheduleType !== null && !isScheduleType(scheduleType)) {
      throw new BackendError(
        'unknown',
        `plan item ${row.commitment_id} has schedule type ${scheduleType}`,
      )
    }
    return {
      commitmentId: row.commitment_id,
      kind: row.kind,
      section: row.section,
      state: row.state,
      presetKey: row.preset_key ?? null,
      customName: row.custom_name ?? null,
      activityName: row.activity_name ?? row.custom_name ?? row.preset_key ?? '',
      name: row.name ?? null,
      scheduleType,
      days: row.days ?? null,
      target: row.target ?? null,
      endDate: row.end_date ?? null,
      deadline: row.deadline ?? null,
      startsOn: row.starts_on ?? null,
      endsOn: row.ends_on ?? null,
      canEdit: row.can_edit ?? false,
      canDelete: row.can_delete ?? false,
    }
  })
}

type CommitmentRow = Database['public']['Functions']['get_commitment']['Returns'][number]

/** The `get_commitment` row as domain details. An unknown type or state is a server bug. */
export function toCommitmentDetails(row: CommitmentRow): CommitmentDetails {
  if (!isScheduleType(row.schedule_type)) {
    throw new BackendError(
      'unknown',
      `commitment ${row.commitment_id} has schedule type ${row.schedule_type}`,
    )
  }
  if (!isCommitmentState(row.state)) {
    throw new BackendError('unknown', `commitment ${row.commitment_id} has state ${row.state}`)
  }
  return {
    commitmentId: row.commitment_id,
    groupId: row.group_id,
    presetKey: row.preset_key ?? null,
    customName: row.custom_name ?? null,
    activityName: row.activity_name ?? row.custom_name ?? row.preset_key ?? '',
    scheduleType: row.schedule_type,
    days: row.days ?? null,
    target: row.target ?? null,
    endDate: row.end_date ?? null,
    changesFrom: row.changes_from,
    minEndDate: row.min_end_date,
    state: row.state,
    canEdit: row.can_edit,
  }
}

/** `update_commitment` arguments: only the fields that apply are sent (the rest default to null). */
export function toUpdateCommitmentArgs(input: UpdateCommitmentInput) {
  return {
    p_commitment_id: input.commitmentId,
    ...(input.days !== null ? { p_days: input.days } : {}),
    ...(input.target !== null ? { p_target: input.target } : {}),
    ...(input.endDate !== null ? { p_end_date: input.endDate } : {}),
  }
}

export const planAdapter: Pick<
  BackendPort,
  | 'planPreview'
  | 'addCommitment'
  | 'addTask'
  | 'getTask'
  | 'renameTask'
  | 'deleteTask'
  | 'getMyPlan'
  | 'getCommitment'
  | 'updateCommitment'
  | 'endCommitment'
> = {
  async planPreview(groupId, target, endDate) {
    const { data, error, status } = await supabase.rpc('plan_preview', {
      p_group_id: groupId,
      ...(target !== null ? { p_target: target } : {}),
      ...(endDate !== null ? { p_end_date: endDate } : {}),
    })
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'plan_preview returned no row')
    return toPlanPreview(row)
  },

  async addCommitment(input) {
    const { data, error, status } = await supabase.rpc('add_commitment', toAddCommitmentArgs(input))
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'add_commitment returned no row')
    return { commitmentId: row.commitment_id, startsOn: row.starts_on }
  },

  async addTask(input) {
    const { data, error, status } = await supabase.rpc('add_task', toAddTaskArgs(input))
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'add_task returned no row')
    return { commitmentId: row.commitment_id }
  },

  async getTask(commitmentId) {
    const { data, error, status } = await supabase.rpc('get_task', {
      p_commitment_id: commitmentId,
    })
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'get_task returned no row')
    return toTaskDetails(row)
  },

  async renameTask(commitmentId, name) {
    const { error, status } = await supabase.rpc('rename_task', {
      p_commitment_id: commitmentId,
      p_name: name,
    })
    if (error) throw toBackendError(error, status)
  },

  async deleteTask(commitmentId) {
    const { error, status } = await supabase.rpc('delete_task', { p_commitment_id: commitmentId })
    if (error) throw toBackendError(error, status)
  },

  async getMyPlan(groupId) {
    const { data, error, status } = await supabase.rpc('get_my_plan', { p_group_id: groupId })
    if (error) throw toBackendError(error, status)
    return toMyPlanItems(data ?? [])
  },

  async getCommitment(commitmentId) {
    const { data, error, status } = await supabase.rpc('get_commitment', {
      p_commitment_id: commitmentId,
    })
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'get_commitment returned no row')
    return toCommitmentDetails(row)
  },

  async updateCommitment(input) {
    const { data, error, status } = await supabase.rpc(
      'update_commitment',
      toUpdateCommitmentArgs(input),
    )
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'update_commitment returned no row')
    return { changesFrom: row.changes_from }
  },

  async endCommitment(commitmentId) {
    const { data, error, status } = await supabase.rpc('end_commitment', {
      p_commitment_id: commitmentId,
    })
    if (error) throw toBackendError(error, status)
    const row = data?.[0]
    if (!row) throw new BackendError('unknown', 'end_commitment returned no row')
    return { endsAfterWeekStart: row.ends_after_week_start }
  },
}
