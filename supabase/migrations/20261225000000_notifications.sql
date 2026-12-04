-- Notifications (Story 6.2, FR-35, AD-3, AD-10, AD-14, AD-16, AD-17).
--
-- One row per recipient per thing worth telling them (a nudge, a reminder, votes to cast, a vote
-- result, being overtaken, the weekly winner). Every producer (Stories 6.4-6.7) writes rows only
-- through private.queue_notification, in the same transaction as the action that caused them, with
-- an optional dedupe_key so a repeat never writes a second row. push-send (Story 6.3) delivers the
-- pending rows; the client lists them behind the bell and marks one read with
-- mark_notification_read. A row never holds a URL, photo, photo path, caption or freeze reason:
-- params is a snapshot of names and counts, and the client builds the text and route from its own
-- copy and route tables. A member reads only their own rows, and still reads them after leaving the
-- group (no membership check). Clients never write the table directly.
--
-- Tick step 7 prunes rows older than 30 days (catches up after a pause: it deletes by age, not by
-- window). Additive only: one new table, new functions; the tick replaced in place with step 7 in
-- its slot. The routines call now() unqualified on purpose (pgTAP re-points their search_path at
-- test_overrides so tests.freeze_time moves the clock).

-- 1. Table
create table public.notifications (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  group_id uuid not null references public.groups (id) on delete cascade,
  type text not null
    constraint notifications_type_check
    check (type in ('nudge', 'reminder', 'votes_to_cast', 'vote_results', 'overtaken', 'weekly_winner')),
  target_kind text null
    constraint notifications_target_kind_check
    check (target_kind in ('challenge', 'freeze', 'checkin', 'week')),
  target_id uuid null,
  week_start date null,
  session_id uuid null references public.sessions (id) on delete set null,
  -- No foreign key yet: Story 6.4 adds the reminders table and the key.
  reminder_id uuid null,
  -- A snapshot of names and counts for the copy table. Never a caption, photo path, URL or reason.
  params jsonb not null default '{}'::jsonb
    constraint notifications_params_check
    check (jsonb_typeof(params) = 'object'
           and not (params ?| array['caption', 'photo_path', 'url', 'reason'])),
  dedupe_key text null
    constraint notifications_dedupe_key_key unique
    constraint notifications_dedupe_key_check
    check (pg_catalog.char_length(dedupe_key) <= 200),
  read_at timestamptz null,
  push_wanted boolean not null default true,
  push_status text null
    constraint notifications_push_status_check
    check (push_status in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  push_attempts integer not null default 0
    constraint notifications_push_attempts_check
    check (push_attempts >= 0),
  push_claimed_at timestamptz null,
  pushed_at timestamptz null,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  -- No target; a check-in, challenge or freeze by id; or a week by its start date. The
  -- "target_kind is not null" guards keep the check from passing on null (a target id without a
  -- kind would otherwise read unknown, which a check accepts).
  constraint notifications_target_check check (
    (target_kind is null and target_id is null)
    or (target_kind is not null and target_kind in ('challenge', 'freeze', 'checkin') and target_id is not null)
    or (target_kind is not null and target_kind = 'week' and target_id is null and week_start is not null)
  )
);

-- The bell list (newest first, keyset on created_at, id) and the unread count.
create index notifications_user_created_idx
  on public.notifications (user_id, created_at desc, id desc);
-- push-send's claim (Story 6.3).
create index notifications_push_pending_idx
  on public.notifications (created_at)
  where push_status in ('pending', 'sending');
-- Tick step 7's prune.
create index notifications_created_at_idx
  on public.notifications (created_at);

-- 2. Trigger: updated_at on every update (shared function).
create trigger notifications_set_updated_at
  before update on public.notifications
  for each row execute function private.set_updated_at();

-- 3. Row level security: own rows only, read only. No membership check, so a member still reads
--    their rows after leaving the group.
alter table public.notifications enable row level security;

create policy notifications_select_own
  on public.notifications
  for select
  to authenticated
  using (user_id = (select auth.uid()));

-- 4. Grants (the baseline revoked all defaults). Read only for authenticated; nothing for anon.
revoke all on table public.notifications from public, anon, authenticated;
grant select on table public.notifications to authenticated;

-- 5. The one producer path (AD-10). Called by RPCs and tick steps in the same transaction as the
--    action. Writes a pending push row; a repeated dedupe_key writes nothing and returns null.
--    Story 6.8 redefines it to read notification prefs.
create or replace function private.queue_notification(
  p_user_id uuid,
  p_group_id uuid,
  p_type text,
  p_target_kind text,
  p_target_id uuid,
  p_week_start date,
  p_session_id uuid,
  p_reminder_id uuid,
  p_params jsonb,
  p_dedupe_key text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.notifications (
    user_id, group_id, type, target_kind, target_id, week_start, session_id, reminder_id,
    params, dedupe_key, push_wanted, push_status
  )
  values (
    p_user_id, p_group_id, p_type, p_target_kind, p_target_id, p_week_start, p_session_id,
    p_reminder_id, coalesce(p_params, '{}'::jsonb), p_dedupe_key, true, 'pending'
  )
  on conflict (dedupe_key) do nothing
  returning id into v_id;

  return v_id;
end;
$$;

-- 6. RPC: mark one of the caller's notifications read (AD-14). Idempotent: a second call keeps the
--    first read_at. Another user's row or a missing id raises not_found and changes nothing.
create or replace function public.mark_notification_read(p_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_read_at timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  update public.notifications n
  set read_at = coalesce(n.read_at, now())
  where n.id = p_id
    and n.user_id = v_uid
  returning n.read_at into v_read_at;

  if v_read_at is null then
    raise exception 'not_found';
  end if;

  return v_read_at;
end;
$$;

-- 7. Tick step 7: retention. Deletes every row older than 30 days (by age, so it catches up after a
--    pause). Returns null (an error is raised and caught by the tick).
create or replace function private.tick_step_7_retention()
returns text
language plpgsql
set search_path = ''
as $$
begin
  delete from public.notifications n
  where n.created_at < now() - interval '30 days';

  return null;
end;
$$;

-- 8. The tick (from 20261215000000_challenges.sql) with step 7 in its slot. Step 7 runs whatever
--    happened before it and never blocks another step; its error is recorded as step 7 when no
--    earlier step already recorded one (the heartbeat keeps the first failure).
create or replace function private.tick()
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_failed_before_lock boolean := false;
  v_error_step smallint;
  v_error text;
  v_error_at timestamptz;
  v_step_error text;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('proofy.tick')) then
    return;
  end if;

  -- Step 1: group weeks and sessions. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_1_sessions();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 1;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 1;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 2: pending time zones. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_2_time_zones();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 2;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 2;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 3: close due votes. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_3_close_votes();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 3;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 3;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 4: stamp misses. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_4_misses();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 4;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 4;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 5: lock due weeks. Skipped when any of steps 1 to 4 failed (AD-17).
  if not v_failed_before_lock then
    begin
      v_step_error := private.lock_due_weeks();
      if v_step_error is not null then
        v_error_step := 5;
        v_error := v_step_error;
        v_error_at := now();
      end if;
    exception when others then
      v_error_step := 5;
      v_error := sqlerrm;
      v_error_at := now();
    end;
  end if;

  -- Step 6: nudges and reminders (Epic 6).

  -- Step 7: notification retention (30 days). Always runs; never blocks another step.
  begin
    v_step_error := private.tick_step_7_retention();
    if v_step_error is not null and v_error_step is null then
      v_error_step := 7;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    if v_error_step is null then
      v_error_step := 7;
      v_error := sqlerrm;
      v_error_at := now();
    end if;
  end;

  -- Step 8: heartbeat. Always runs.
  begin
    perform private.tick_step_8_heartbeat(v_error_step, v_error, v_error_at);
  exception when others then
    raise warning 'proofy tick: heartbeat failed: %', sqlerrm;
  end;
end;
$$;

-- 9. Grants (AD-16). The helper, step 7 and the tick stay closed; mark_notification_read is a
--    client RPC for signed-in members only.
revoke execute on function private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)
  from public, anon, authenticated;
revoke execute on function private.tick_step_7_retention() from public, anon, authenticated;
revoke execute on function private.tick() from public, anon, authenticated;
revoke execute on function public.mark_notification_read(uuid) from public, anon;
grant execute on function public.mark_notification_read(uuid) to authenticated;
