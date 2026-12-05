import type { NotificationFields } from '@/domain/notifications'

/**
 * Notification text (Story 6.2, UX copy): built only from `type`, `target_kind` and the row's
 * `params` snapshot, for the bell list and (bundled into the service worker) the push itself.
 *
 * Params contract (snake_case, written by the producers in Stories 6.4-6.7). Every row: `group_name`.
 * - `nudge`, `reminder`: `activity_name` (the task's name for a task).
 * - `votes_to_cast` + `challenge`: `challenger_name`, `owner_name`, `activity_name`.
 * - `votes_to_cast` + `freeze`: `requester_name`, `activity_name`, `day_label` ("Sat"; null for a
 *   times-per-week habit).
 * - `vote_results` + `checkin`: `role` (`owner` | `challenger`), `owner_name`, `activity_name`,
 *   `outcome` (`counts` | `doesnt_count`), `counts_votes`, `doesnt_votes`, optional `left_names`.
 * - `vote_results` + `freeze`: `activity_name`, `outcome` (`approved` | `denied`), optional
 *   `left_names`.
 * - Overturns (Epic 6 retro F2): the owner's new row is `vote_results` + `checkin` with `role` owner,
 *   `outcome` counts, `overturn: true` and `freeze_cancelled` (true when it cancelled an approved
 *   freeze). Earlier result rows of that challenge, and the cancelled freeze's result row, get
 *   `overturned: true` in place and read as overturned.
 * - `overtaken`: `passer_name`. `weekly_winner`: `winner_count`.
 * Anything unknown or missing reads "Something new is waiting in Proofy." It never throws.
 */

export const NOTIFICATION_FALLBACK_TEXT = 'Something new is waiting in Proofy.'

export interface NotificationText {
  /** The sentence for the list row (no " · {Group}" suffix: the row's meta names the group). */
  text: string
  /** The group's name from the snapshot, or null when missing. */
  groupName: string | null
  /** The full line for a push: the sentence plus " · {Group}" where the copy has it. */
  line: string
}

function str(params: NotificationFields['params'], key: string): string | null {
  const value = params[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function count(params: NotificationFields['params'], key: string): number | null {
  const value = params[key]
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function flag(params: NotificationFields['params'], key: string): boolean {
  return params[key] === true
}

function names(params: NotificationFields['params'], key: string): string[] {
  const value = params[key]
  if (!Array.isArray(value)) return []
  return value.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
}

/** "Ada", "Ada and Sam", "Ada, Sam and Lee". */
export function joinNames(list: readonly string[]): string {
  if (list.length <= 1) return list[0] ?? ''
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

/**
 * "Ada left before it closed." for the members whose ballot was dropped when they left (Epic 5 retro
 * F2/Q2), else "". Shared by the result notification and the Feed's ruling and freeze result stickies.
 */
export function leftBeforeCloseText(list: readonly string[]): string {
  return list.length > 0 ? `${joinNames(list)} left before it closed.` : ''
}

/** " Ada left before it closed." when a leaver's ballot was dropped, else "". */
function leftNote(params: NotificationFields['params']): string {
  const text = leftBeforeCloseText(names(params, 'left_names'))
  return text ? ` ${text}` : ''
}

/**
 * The challenge tally, the ruling's side first: "2 said it counts, 1 said it doesn't." A side with
 * no votes is left out; no votes at all leaves out the sentence.
 */
function tally(counted: boolean, countsVotes: number, doesntVotes: number): string {
  const countsPart = countsVotes > 0 ? `${countsVotes} said it counts` : null
  const parts = counted
    ? [countsPart, doesntVotes > 0 ? `${doesntVotes} said it doesn't` : null]
    : [doesntVotes > 0 ? `${doesntVotes} said it doesn't count` : null, countsPart]
  const present = parts.filter((part): part is string => part !== null)
  return present.length > 0 ? ` ${present.join(', ')}.` : ''
}

/** The sentence, and whether the copy ends with " · {Group}" (else the group is in the sentence). */
function sentence(
  fields: Pick<NotificationFields, 'type' | 'targetKind' | 'params'>,
  group: string | null,
): { text: string; suffix: boolean } | null {
  const { params } = fields
  const activity = str(params, 'activity_name')
  switch (fields.type) {
    case 'nudge':
      return activity ? { text: `${activity} is still due today`, suffix: true } : null
    case 'reminder':
      return activity ? { text: `${activity} o'clock. Proofy says: snap it.`, suffix: true } : null
    case 'votes_to_cast': {
      if (!activity) return null
      if (fields.targetKind === 'freeze') {
        const requester = str(params, 'requester_name')
        if (!requester) return null
        const day = str(params, 'day_label')
        const text = day
          ? `${requester} wants ${activity} on ${day} frozen. Approve or deny?`
          : `${requester} wants one ${activity} session off this week. Approve or deny?`
        return { text, suffix: true }
      }
      const challenger = str(params, 'challenger_name')
      const owner = str(params, 'owner_name')
      if (!challenger || !owner) return null
      return {
        text: `${challenger} questioned ${owner}'s ${activity}. Does this count?`,
        suffix: true,
      }
    }
    case 'vote_results': {
      if (!activity) return null
      const outcome = str(params, 'outcome')
      if (fields.targetKind === 'freeze' || outcome === 'approved' || outcome === 'denied') {
        if (outcome !== 'approved' && outcome !== 'denied') return null
        if (outcome === 'approved' && flag(params, 'overturned')) {
          return {
            text: `Your ${activity} freeze was approved, then cancelled: the check-in counts again.`,
            suffix: true,
          }
        }
        return {
          text: `Your ${activity} freeze was ${outcome}.${leftNote(params)}`,
          suffix: true,
        }
      }
      if (outcome !== 'counts' && outcome !== 'doesnt_count') return null
      const role = str(params, 'role')
      const owner = str(params, 'owner_name')
      let subject: string
      if (role === 'owner') subject = 'Your'
      else if (role === 'challenger' && owner) subject = `${owner}'s`
      else return null
      if (role === 'owner' && outcome === 'counts' && flag(params, 'overturn')) {
        const freeze = flag(params, 'freeze_cancelled') ? ' Your freeze on it is cancelled.' : ''
        return {
          text: `Your ${activity} check-in counts now. The ruling was overturned.${freeze}`,
          suffix: true,
        }
      }
      if (outcome === 'doesnt_count' && flag(params, 'overturned')) {
        return {
          text: `${subject} ${activity} check-in didn't count, but the ruling was overturned. It counts now.`,
          suffix: true,
        }
      }
      const counted = outcome === 'counts'
      const verdict = counted ? 'counts.' : "didn't count."
      const votes = tally(
        counted,
        count(params, 'counts_votes') ?? 0,
        count(params, 'doesnt_votes') ?? 0,
      )
      return {
        text: `${subject} ${activity} check-in ${verdict}${votes}${leftNote(params)}`,
        suffix: true,
      }
    }
    case 'overtaken': {
      const passer = str(params, 'passer_name')
      return passer && group
        ? { text: `${passer} just passed you on ${group}.`, suffix: false }
        : null
    }
    case 'weekly_winner': {
      if (!group) return null
      // A week without winners never gets a row (Story 6.6); a 0 here reads as the fallback.
      const winners = count(params, 'winner_count') ?? 1
      if (winners === 0) return null
      const text =
        winners > 1 ? `${group} has winners. Come see who.` : `${group} has a winner. Come see who.`
      return { text, suffix: false }
    }
    default:
      return null
  }
}

/** The text of one notification (list row and push), from its type, target kind and params. */
export function notificationText(
  fields: Pick<NotificationFields, 'type' | 'targetKind' | 'params'>,
): NotificationText {
  const groupName = str(fields.params, 'group_name')
  const built = sentence(fields, groupName)
  if (!built) {
    return { text: NOTIFICATION_FALLBACK_TEXT, groupName, line: NOTIFICATION_FALLBACK_TEXT }
  }
  const line = built.suffix && groupName ? `${built.text} · ${groupName}` : built.text
  return { text: built.text, groupName, line }
}
