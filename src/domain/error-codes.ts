/**
 * RPC error contract (AD-14). RPCs raise exceptions whose message is a stable snake_case code; this
 * is the one table that turns a code into copy. Later stories add their codes here.
 */
export const ERROR_COPY = {
  invalid_display_name: 'Pick a name your friends will recognize.',
  invalid_time_zone:
    "Your phone's time zone isn't one we know. Check its date and time settings, then try again.",
  invalid_group_name: 'Give the group a name.',
  profile_required: 'Set your display name first, then try again.',
  // Story 7.2: the account was deleted and its sign-in is not gone yet.
  account_deleting: 'This account is being deleted. Try again in a few minutes.',
  not_admin: "Only the group's admin can do that.",
  not_member: "You're not in this group anymore.",
  invite_not_found: "That invite code doesn't work. Check it with whoever sent it.",
  invite_expired: 'This invite expired. Ask the admin for a fresh one.',
  group_full: 'That group is full. 10 is the max.',
  cannot_remove_self: "You can't remove yourself. Use Leave group instead.",
  invalid_activity: 'Pick an activity.',
  invalid_plan: 'Check the days or times per week, then try again.',
  invalid_end_date: 'Pick a later end date.',
  schedule_type_locked: 'This activity already has a schedule type in this group.',
  invalid_deadline: 'Pick a deadline from today to Sunday.',
  task_locked: "This task's deadline has passed. It can't change now.",
  not_found: "That's not on your plan anymore.",
  commitment_ended: "That's already wrapped up.",
  bad_capture_time: "Your phone's clock is ahead. Fix its date and time, then retake the photo.",
  week_locked: "That week has locked, so this photo can't count.",
  photo_missing: "The photo didn't finish uploading. Tap Retry.",
  checkin_conflict: 'That photo was already posted.',
  invalid_caption: 'Keep the caption to 80 characters.',
  invalid_goal: 'Pick a target from 50% to 100%, in steps of 5.',
  // Story 5.1 (challenges). `week_locked` keeps its check-in copy above; the challenge flow shows
  // the "can't be questioned anymore" line for it (src/domain/challenge.ts).
  own_checkin: "You can't question your own check-in.",
  already_challenged: "That check-in can't be questioned anymore.",
  challenge_expired: "That check-in can't be questioned anymore.",
  group_waiting: 'Questioning a check-in needs a second member in the group.',
  // Story 5.2 (votes).
  vote_closed: "That vote's already wrapped up.",
  undo_expired: "That vote's already final.",
  not_eligible: "You can't vote on this one.",
  already_voted: 'You already voted on this one.',
  invalid_vote: "Pick Counts or Doesn't count.",
  // Story 5.3 (overturn). `not_admin` and `week_locked` keep their copy above; the overturn flow
  // shows its own lines for them (src/domain/challenge.ts).
  not_fake_ruling: "Only a check-in that didn't count can be overturned.",
  already_overturned: 'That check-in already counts again.',
  // Raised from Epic 5 (freezes); the outbox already treats it as final (Story 3.3).
  session_frozen: 'That session is already frozen.',
  // Story 5.4 (freeze requests). `week_locked` and `not_member` keep their copy above; the freeze
  // flow shows its own line for `week_locked` (src/domain/freeze.ts).
  reason_required: 'Add a reason so the group knows why.',
  invalid_freeze: "That can't be frozen. Pick another session.",
  freeze_window_closed: "That session can't be frozen anymore.",
  session_done: "That session's already done, so there's nothing to freeze.",
  freeze_pending: 'There is already a freeze request on that session.',
  fake_ruling_miss: "The group said that check-in doesn't count, so this miss can't be frozen.",
  target_met: "That week's target is already met, so there's nothing to freeze.",
  // Story 6.4 (reminders), copy changed by Story 7.3 (AC, 2026-11-21). The other actions that raise
  // `rate_limited` word it in RATE_LIMITED_COPY below.
  rate_limited: '10 reminders is the max for one habit.',
  // Story 6.8 (notification settings).
  invalid_type: "That kind of notification can't be switched off here.",
  // Story 7.5 (survey). The Sheet only sends its own answers; a stale client gets this copy.
  invalid_answer: "That answer isn't one of the options.",
} as const

export type RpcErrorCode = keyof typeof ERROR_COPY

/**
 * Story 7.3: `rate_limited` worded per action (the caps live in SQL `private.rate_cap`). The
 * check-in's line names the held photo, so it lives in src/domain/outbox.ts (`heldBannerText`).
 */
export const RATE_LIMITED_COPY = {
  /** Toast on "Make a new one" (`create_invite`, more than 20 open invites). */
  invite: "That's 20 open invites. Let some expire first.",
  /** Field error in the Plan sheet (`set_reminders`, more than 10). */
  reminder: ERROR_COPY.rate_limited,
  /** Inline retry area of the question-it confirm Sheet (`create_challenge`, 20 in 24 h). */
  challenge: "That's 20 questioned check-ins today. Try again tomorrow.",
} as const

export function isRpcErrorCode(value: unknown): value is RpcErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_COPY, value)
}

export function errorCopy(code: RpcErrorCode): string {
  return ERROR_COPY[code]
}

/** `network`: no response at all (offline, DNS). `unknown`: anything not in the table. */
export type BackendErrorCode = RpcErrorCode | 'network' | 'unknown'

/** The only error type `BackendPort` data and RPC methods throw. */
export class BackendError extends Error {
  readonly code: BackendErrorCode
  /**
   * The RPC exception's DETAIL, when it carries one (PostgREST `details`), e.g. `week_locked`'s JSON
   * `{lock_at, time_zone}`. Null when there is none.
   */
  readonly detail: string | null

  constructor(code: BackendErrorCode, message: string = code, detail: string | null = null) {
    super(message)
    this.name = 'BackendError'
    this.code = code
    this.detail = detail
  }
}

export function isBackendError(error: unknown): error is BackendError {
  return error instanceof BackendError
}

/** The code of a `BackendError`; `unknown` for anything else thrown. */
export function backendErrorCode(error: unknown): BackendErrorCode {
  return isBackendError(error) ? error.code : 'unknown'
}
