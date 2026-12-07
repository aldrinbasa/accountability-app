import type { GroupActivity, PresetActivity } from '@/domain/activities'
import type { AuthUser } from '@/domain/auth'
import type { Board, GroupWeek } from '@/domain/board'
import type { MemberProfile, Title } from '@/domain/badges'
import type { CreateChallengeResult, OverturnResult } from '@/domain/challenge'
import type { WinnerWeek } from '@/domain/winner'
import type {
  CheckinPhotoSize,
  CheckinTarget,
  PostCheckinInput,
  PostCheckinResult,
} from '@/domain/checkin'
import type { FeedCheckin, FeedItem, FeedRows, FeedRowsRequest } from '@/domain/feed'
import type {
  FreezeOption,
  FreezeRequest,
  RequestFreezeInput,
  RequestFreezeResult,
} from '@/domain/freeze'
import type { GoalPeriod, GroupGoal } from '@/domain/goal'
import type { GroupMember, Invite, InvitePreview, MyGroupsSnapshot } from '@/domain/groups'
import type {
  CommitmentDetails,
  MyPlanItem,
  UpdateCommitmentInput,
  UpdateCommitmentResult,
} from '@/domain/my-plan'
import type {
  AddCommitmentInput,
  AddCommitmentResult,
  AddTaskInput,
  AddTaskResult,
  PlanPreview,
  TaskDetails,
} from '@/domain/plan'
import type { NotificationPrefType, NotificationPrefs } from '@/domain/notification-prefs'
import type { AppNotification, NotificationCursor } from '@/domain/notifications'
import type { SurveyAnswer, SurveyStatus } from '@/domain/survey'
import type { Profile } from '@/domain/profile'
import type { MyReminder } from '@/domain/reminders'
import type { PushDeviceSubscription } from '@/domain/push'
import type { TimeZoneState } from '@/domain/time-zones'
import type { TodayItem, TodaySummary } from '@/domain/today'
import type { Streak } from '@/domain/streaks'
import type { AnyVoteChoice, CastVoteResult, VoteKind, VoteTally } from '@/domain/vote'

/**
 * The app's one backend contract (AD-1). Story 1.3 adds the auth surface; later stories add reads,
 * RPCs and uploads. Implemented in src/adapters/supabase, wired only in src/app/composition.ts.
 *
 * Every auth method rejects with `AuthError` (src/domain/auth.ts) carrying an `AuthErrorCode`.
 * Every data and RPC method rejects with `BackendError` (src/domain/error-codes.ts): an RPC error
 * code from the AD-14 table, `network`, or `unknown`.
 */
export interface BackendPort {
  /** The stored session's user (survives app restarts), or null when signed out. */
  getSession(): Promise<AuthUser | null>
  /** Subscribe to session changes (sign-in, sign-out, other tabs). Returns an unsubscribe function. */
  onAuthChange(callback: (user: AuthUser | null) => void): () => void
  /**
   * Email a 6-digit code (the email is code-only; `redirectTo` is kept for a future link).
   * `captchaToken` (Story 7.3): the Turnstile token when the captcha is on.
   */
  sendEmailCode(email: string, redirectTo: string, captchaToken?: string): Promise<void>
  /** Verify the 6-digit code from the email. Creates the session in this browser context. */
  verifyEmailCode(email: string, code: string): Promise<AuthUser>
  /** Verify the `token_hash` from the email link. */
  verifyEmailLink(tokenHash: string): Promise<AuthUser>
  /** Finish a Google sign-in: exchange the `code` the OAuth redirect brought back (PKCE). */
  exchangeOAuthCode(code: string): Promise<AuthUser>
  /** Start Google sign-in. Navigates away; Google returns to `redirectTo`. */
  signInWithGoogle(redirectTo: string): Promise<void>
  /**
   * End the session: this device only by default; `global` (Story 7.2, after an account deletion)
   * ends every session of the account.
   */
  signOut(options?: { scope?: 'local' | 'global' }): Promise<void>

  /**
   * Story 6.1: upsert this device's push subscription for the signed-in user, keyed by `endpoint`
   * (the database refreshes `last_seen_at`). `taken`: the endpoint is saved for another account, so
   * the caller replaces the browser subscription and saves the new one.
   */
  savePushSubscription(subscription: PushDeviceSubscription): Promise<'saved' | 'taken'>
  /** Story 6.1: delete the signed-in user's row for `endpoint` (no row: nothing happens). */
  deletePushSubscription(endpoint: string): Promise<void>

  /**
   * Story 6.2: the signed-in user's notifications created at or after `since` (ISO), newest first
   * (`created_at desc, id desc`), up to `limit`, strictly older than `before` when given. Rows from
   * groups they have left are included (owner-only RLS).
   */
  listNotifications(request: {
    since: string
    limit: number
    before?: NotificationCursor
  }): Promise<AppNotification[]>
  /** Story 6.2: how many of the signed-in user's notifications since `since` are unread. */
  countUnreadNotifications(since: string): Promise<number>
  /**
   * Story 6.2 `mark_notification_read`: marks the caller's own row read (an already read row keeps
   * its time) and resolves with `read_at`. Rejects with `not_found` for any other id.
   */
  markNotificationRead(id: string): Promise<string>

  /** The signed-in member's own profile, or null before Setup. */
  getMyProfile(): Promise<Profile | null>
  /**
   * `save_profile`: creates the caller's profile, or on an existing one changes only the display
   * name (the zone is kept). Resolves with the stored profile.
   */
  saveProfile(displayName: string, timeZone: string): Promise<Profile>
  /**
   * `set_time_zone`: the caller's zone (no `groupId`) or a group's zone (admin only), from the next
   * Monday; the current zone clears a waiting change. Resolves with the row's zones after the change.
   * Rejects with `invalid_time_zone`, `profile_required`, `not_member` or `not_admin`.
   */
  setTimeZone(timeZone: string, groupId?: string): Promise<TimeZoneState>
  /**
   * Uploads the profile photo (one 256 px WebP) to `avatars/{path}` (`{user_id}/{version}.webp`, no
   * upsert). An object that already exists counts as uploaded. Rejects with `network` or `unknown`.
   */
  uploadAvatar(path: string, photo: Blob): Promise<void>
  /** Points the caller's own `profiles.avatar_path` at `path`. Resolves with the stored profile. */
  setAvatarPath(path: string): Promise<Profile>
  /**
   * 10-minute signed URLs for avatar object paths (one request for all). A path the caller may not
   * read maps to null.
   */
  signAvatarPhotos(paths: readonly string[]): Promise<Record<string, string | null>>

  /**
   * The signed-in member's current groups, each with its member count, plus the groups they are no
   * longer in (latest ended membership each, for the stale-link Empty state and the removed notice).
   */
  listMyGroups(): Promise<MyGroupsSnapshot>
  /** `create_group`: a new group with the caller as admin and their profile zone. Resolves with its id. */
  createGroup(name: string): Promise<string>

  /**
   * `create_invite` (admin only): the group's newest unexpired invite, or a new one when `fresh` is
   * true or none is left. Rejects with `not_admin` / `not_member`.
   */
  createInvite(groupId: string, fresh: boolean): Promise<Invite>
  /** `get_invite`: what a code leads to. Rejects with `invite_not_found` for an unknown code. */
  getInvite(code: string): Promise<InvitePreview>
  /**
   * `join_group`: joins with a code and resolves with the group id (unchanged for a current
   * member). Rejects with `invite_expired`, `group_full`, `invite_not_found` or `profile_required`.
   */
  joinGroup(code: string): Promise<string>

  /**
   * A group's current members with display names and avatar paths, in handover order (earliest
   * joined first).
   */
  listMembers(groupId: string): Promise<GroupMember[]>
  /** `leave_group`: ends the caller's membership. Rejects with `not_member`. */
  leaveGroup(groupId: string): Promise<void>
  /**
   * Story 7.2: `delete_account` deletes the caller's account and everything they posted (a repeat
   * call succeeds and changes nothing).
   */
  deleteAccount(): Promise<void>
  /**
   * `remove_member` (admin only): ends another member's membership. Rejects with `not_admin`,
   * `cannot_remove_self` or `not_member`.
   */
  removeMember(groupId: string, userId: string): Promise<void>

  /** The 20 global preset activities, in display order (`preset_activities` by `sort`). */
  listPresetActivities(): Promise<PresetActivity[]>
  /**
   * A group's activities (`group_activity_options`): its preset rows and its members' custom
   * activities. Current members only (RLS); anyone else reads an empty list.
   */
  listGroupActivities(groupId: string): Promise<GroupActivity[]>

  /**
   * `plan_preview`: the member's today, current week, a new commitment's first Monday, the earliest
   * end date and, for a times-per-week `target` with an `endDate` that cuts the last week short, its
   * pro-rated target. Rejects with `not_member` or `invalid_plan`.
   */
  planPreview(groupId: string, target: number | null, endDate: string | null): Promise<PlanPreview>
  /**
   * `add_commitment`: starts next Monday in the member's zone. Rejects with `not_member`,
   * `invalid_plan`, `invalid_activity`, `invalid_end_date` or `schedule_type_locked`.
   */
  addCommitment(input: AddCommitmentInput): Promise<AddCommitmentResult>

  /**
   * `add_task`: a one-off task that counts this week at once (its single session is written now).
   * Rejects with `not_member`, `invalid_plan` (name), `invalid_deadline` or `invalid_activity`.
   */
  addTask(input: AddTaskInput): Promise<AddTaskResult>
  /** `get_task`: one of the caller's own tasks for edit mode. Rejects with `not_found`. */
  getTask(commitmentId: string): Promise<TaskDetails>
  /**
   * `rename_task`: until the task's session ends. Rejects with `not_found`, `invalid_plan` or
   * `task_locked`.
   */
  renameTask(commitmentId: string, name: string): Promise<void>
  /** `delete_task`: before the deadline day starts. Rejects with `not_found` or `task_locked`. */
  deleteTask(commitmentId: string): Promise<void>

  /**
   * `get_today_items`: the member's Today rows in a group, each placed by the server in
   * `due_today`, `this_week` or `starts_next_week`, in display order. Rejects with `not_member`.
   */
  getTodayItems(groupId: string): Promise<TodayItem[]>
  /**
   * `get_today_summary`: the member-local today and week, the week number and this week's planned,
   * done and left counts. Rejects with `not_member`.
   */
  getTodaySummary(groupId: string): Promise<TodaySummary>

  /**
   * `get_my_plan`: the member's commitments and tasks in a group, each with the server's section
   * (`current` / `past`), state and dates, in display order. Rejects with `not_member`.
   */
  getMyPlan(groupId: string): Promise<MyPlanItem[]>
  /** `get_commitment`: one of the caller's own commitments for edit mode. Rejects with `not_found`. */
  getCommitment(commitmentId: string): Promise<CommitmentDetails>
  /**
   * `update_commitment`: a new version from the member's next Monday (replacing a pending one).
   * Rejects with `not_found`, `commitment_ended`, `invalid_plan` or `invalid_end_date`.
   */
  updateCommitment(input: UpdateCommitmentInput): Promise<UpdateCommitmentResult>
  /**
   * `end_commitment`: sessions continue through this Sunday (a commitment that has not started
   * ends at once). Resolves with the last week that has sessions' Monday. Rejects with `not_found`
   * or `commitment_ended`.
   */
  endCommitment(commitmentId: string): Promise<{ endsAfterWeekStart: string }>

  /**
   * Story 6.4 `get_my_reminders`: every reminder of the caller in their current groups, on habits
   * that are still active and tasks whose session has not ended, ordered by group, title and time.
   */
  listMyReminders(): Promise<MyReminder[]>
  /**
   * Story 6.4 `set_reminders`: replaces the caller's reminder times (`HH:MM`) on one habit or task
   * (an empty list removes them all). Rejects with `not_member`, `commitment_ended` or
   * `rate_limited` (more than 10 times).
   */
  setReminders(commitmentId: string, times: readonly string[]): Promise<void>

  /**
   * Story 6.8: the caller's notification prefs (owner-only `notification_prefs` rows); a type without
   * a row is on.
   */
  getNotificationPrefs(): Promise<NotificationPrefs>
  /**
   * Story 6.8 `set_notification_pref`: switches one type on or off for the caller (every device and
   * group). Resolves with the saved value. Rejects with `invalid_type`.
   */
  setNotificationPref(type: NotificationPrefType, enabled: boolean): Promise<boolean>

  /**
   * Story 7.5 `survey_status`: whether the caller's 8-week survey is due (their earliest membership,
   * current or ended, started 56 or more days ago and they have no answer yet).
   */
  getSurveyStatus(): Promise<SurveyStatus>
  /**
   * Story 7.5 `answer_survey`: stores the caller's answer once (`dismissed` for any dismissal).
   * Resolves with the stored answer, which a repeat call never changes. Rejects with
   * `invalid_answer` or `profile_required`.
   */
  answerSurvey(answer: SurveyAnswer): Promise<SurveyAnswer>

  /**
   * `get_checkin_targets`: what the camera's picker lists for the member in a group, due today first,
   * each with the server's won't-count reason. Rejects with `not_member`.
   */
  getCheckinTargets(groupId: string): Promise<CheckinTarget[]>
  /**
   * Uploads one WebP rendition to `checkins/{groupId}/{checkinId}/{size}.webp` (no upsert). An object
   * that already exists counts as uploaded. Rejects with `network` or `unknown`.
   */
  uploadCheckinPhoto(
    groupId: string,
    checkinId: string,
    size: CheckinPhotoSize,
    photo: Blob,
  ): Promise<void>
  /**
   * `post_checkin`: the server sets the timing, matches a session (or stores an extra) and returns
   * the week's counts. The same id and payload again return the stored result. Rejects with
   * `bad_capture_time`, `not_member`, `commitment_ended`, `week_locked`, `photo_missing`,
   * `checkin_conflict` or `invalid_caption`. Story 4.1 adds the member's weekly points, rank and
   * the members the post passed.
   */
  postCheckin(input: PostCheckinInput): Promise<PostCheckinResult>

  /**
   * `get_group_week`: the group's current week (Monday and lock time) from its `group_weeks` row
   * (AD-11). Rejects with `not_member`.
   */
  getGroupWeek(groupId: string): Promise<GroupWeek>
  /**
   * `get_board`: the group's ranking for a week (`weekStart` = a `getGroupWeek` Monday), ranked rows
   * first, plus whether the group is waiting. Rejects with `not_member`.
   */
  getBoard(groupId: string, weekStart: string): Promise<Board>
  /**
   * `get_streaks`: the current streak of every commitment (null for a task) of the group's current
   * members, with whether it is back to 0 after a reset (Story 4.2). Rejects with `not_member`.
   */
  getStreaks(groupId: string): Promise<Streak[]>
  /**
   * `get_winner_week`: a locked week's flags, winners, podium members and lock time (Story 4.5);
   * `weekStart` null reads the group's most recent locked week. Null for an unknown or unlocked
   * week (or no locked week yet). Rejects with `not_member`.
   */
  getWinnerWeek(groupId: string, weekStart: string | null): Promise<WinnerWeek | null>
  /**
   * `get_member_profile`: a member in the group (Story 4.6): name, avatar, all-time points, title,
   * the 15 badges with their status, streaks and plan. Null for someone never in the group; a member
   * who left comes back with `isCurrentMember` false. Rejects with `not_member`.
   */
  getMemberProfile(groupId: string, userId: string): Promise<MemberProfile | null>
  /** The `titles` ladder, lowest first. */
  listTitles(): Promise<Title[]>
  /** A member's latest check-ins in the group's feed, newest first, at most `limit`. */
  listMemberCheckins(groupId: string, userId: string, limit: number): Promise<FeedCheckin[]>
  /**
   * `get_group_goal` (Story 4.7): the goal in effect for the current week, its live and monthly
   * averages, every current member's part and the latest decided result. Rejects with `not_member`.
   */
  getGroupGoal(groupId: string): Promise<GroupGoal>
  /**
   * `set_group_goal`: a new goal version from the group's current week. Rejects with `not_member`,
   * `not_admin` or `invalid_goal`.
   */
  setGroupGoal(groupId: string, target: number, period: GoalPeriod): Promise<void>

  /**
   * `feed_items` of a group (check-ins the caller may see and membership events), keyset paged on
   * (`sort_at`, `item_id`), returned newest first: older than `before` or newer than `after`. Items
   * of kinds the app does not render are dropped (the cursors still cover them).
   */
  listFeed(groupId: string, request: FeedRowsRequest): Promise<FeedRows>
  /** One check-in of the group's feed, or null when it is gone, hidden or in another group. */
  getFeedCheckin(groupId: string, checkinId: string): Promise<FeedItem | null>
  /**
   * One challenge or freeze request item of the group's feed (Stories 5.2, 5.5: the
   * `/feed/v/{voteId}` anchor), or null when it is gone or in another group.
   */
  getFeedVote(groupId: string, voteId: string): Promise<FeedItem | null>
  /**
   * The ruling sticky of a check-in of the group's feed (Story 6.6: a `/feed/c/{checkinId}` link to a
   * check-in hidden by a "didn't count" ruling anchors on its ruling), or null when there is none.
   */
  getFeedRuling(groupId: string, checkinId: string): Promise<FeedItem | null>
  /**
   * The group's open votes as Feed items (Story 5.6, Today's "Open votes"): challenges still `open`
   * and freeze requests still `pending`, each with the reader's own ballot and `can_vote`.
   */
  listOpenVotes(groupId: string): Promise<FeedItem[]>
  /**
   * `get_friends_today`: the group's check-ins received since the caller's local midnight, newest
   * first, at most 30 (Today's Friends today strip).
   */
  listFriendsToday(groupId: string): Promise<FeedCheckin[]>
  /**
   * 10-minute signed URLs for check-in photo object paths (one request for all). A path the caller
   * may not read maps to null.
   */
  signCheckinPhotos(paths: readonly string[]): Promise<Record<string, string | null>>
  /**
   * The token-less URL of a check-in photo object: the service worker's photo cache key. Only that
   * cache can answer it (used offline).
   */
  checkinPhotoCacheUrl(path: string): string

  /**
   * `create_challenge` (Story 5.1): challenges another current member's check-in. In a group of two
   * the server rules it Fake at once (`status` `fake`). Rejects with `not_member`, `group_waiting`,
   * `own_checkin`, `already_challenged`, `challenge_expired` or `week_locked`.
   */
  createChallenge(checkinId: string): Promise<CreateChallengeResult>
  /**
   * `overturn_ruling` (Story 5.3): the group's current admin overturns a Fake ruling before the
   * check-in's week locks; the check-in counts again. Rejects with `not_member` (caller or the
   * check-in's owner not a current member), `not_admin`, `not_fake_ruling`, `already_overturned`,
   * `own_checkin` or `week_locked`.
   */
  overturnRuling(challengeId: string): Promise<OverturnResult>
  /**
   * `cast_vote` (Stories 5.2, 5.5): the caller's ballot on an open vote (a challenge's `fake` |
   * `real`, a freeze request's `approve` | `deny`); never closes it. Rejects with
   * `invalid_vote`, `not_member`, `group_waiting`, `vote_closed`, `not_eligible` or `already_voted`.
   */
  castVote(kind: VoteKind, id: string, choice: AnyVoteChoice): Promise<CastVoteResult>
  /**
   * `undo_vote`: deletes the caller's ballot until `cast_at + 6 s` (no ballot: nothing to do).
   * Rejects with `invalid_vote`, `not_member`, `vote_closed` or `undo_expired`.
   */
  undoVote(kind: VoteKind, id: string): Promise<void>
  /**
   * `vote_tallies`: "N of M voted" per open vote of the group (the caller's own pending ballot
   * already counted). Rejects with `not_member`.
   */
  listVoteTallies(groupId: string): Promise<VoteTally[]>

  /**
   * `my_freeze_options` (Story 5.4): what the caller may freeze now in the group, every window
   * computed by the server (AD-11). Rejects with `not_member`.
   */
  listFreezeOptions(groupId: string): Promise<FreezeOption[]>
  /**
   * `my_freeze_requests`: the caller's pending and approved freeze requests in the group's unlocked
   * weeks. Rejects with `not_member`.
   */
  listMyFreezeRequests(groupId: string): Promise<FreezeRequest[]>
  /**
   * `request_freeze`: asks the group to freeze one of the caller's sessions (a day) or one session
   * of a times-per-week week; with 1 current member it is approved at once. Rejects with
   * `not_member`, `reason_required`, `invalid_freeze`, `week_locked`, `session_done`,
   * `session_frozen`, `freeze_pending`, `fake_ruling_miss`, `freeze_window_closed` or `target_met`.
   */
  requestFreeze(input: RequestFreezeInput): Promise<RequestFreezeResult>
}
