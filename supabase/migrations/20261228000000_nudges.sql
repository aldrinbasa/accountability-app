-- 19:00 nudge (Story 6.5, FR-32, FR-35, UX-DR124, AD-4, AD-6, AD-7, AD-10, AD-11, AD-15).
--
-- Tick step 6 also queues one `nudge` notification per session still due today, at 19:00 in the
-- member's time zone (the zone the session's week was built with, private.member_time_zone,
-- DST-correct). A fire time more than an hour old is dropped (a tick paused past 20:00 writes no
-- nudge that day). Rows go through private.queue_notification with session_id set and dedupe_key
-- `nudge:{session_id}`; they stay until the 30-day prune so the lock-step metrics (SM-4) can count
-- nudged sessions. push-send (Story 6.3) pushes them on the next tick.
--
-- Due today:
--   fixed days      today's session is `open` (a pending freeze does not stop it; done or frozen do);
--   task            today is its deadline day and its session is `open`;
--   times per week  the check-ins still needed (non-frozen sessions minus counted, from
--                   private.checkin_counts) equal the days left in the member's week including
--                   today, nothing counted today for that habit, and no nudge for it yet today
--                   (created_at on the member's local day). The row's session is the open session
--                   not nudged before that a check-in would fill first (post_checkin's order: rows
--                   without a pending freeze first, then the lowest slot).
-- Every case needs a current membership, a week that has not locked, and a session that started
-- before 19:00. Waiting groups nudge as usual. Notification prefs come with Story 6.8.
--
-- Additive only: one new function; the tick replaced in place with step 6 running reminders, then
-- nudges, each in its own block. The routines call now() unqualified on purpose (pgTAP re-points
-- their search_path at test_overrides so tests.freeze_time moves the clock).

-- 1. Tick step 6: the 19:00 nudge. Candidates: one row per commitment with a session running now
--    in a current membership, whose member-local 19:00 today has passed within the hour and is not
--    before the session started. Then per candidate (each in its own block, so one bad row never
--    stops the rest; the first error is returned): the week has not locked and the schedule rule
--    holds.
create or replace function private.tick_step_6_nudges()
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_row record;
  v_session_id uuid;
  v_done integer;
  v_target integer;
  v_error text;
begin
  for v_row in
    with running as (
      select
        c.id as commitment_id,
        c.kind,
        c.schedule_type,
        c.name as task_name,
        c.deadline,
        c.group_id,
        c.user_id,
        c.membership_id,
        c.group_activity_id,
        s.id as session_id,
        s.week_start,
        s.slot,
        s.starts_at,
        private.member_time_zone(c.user_id, s.week_start) as tz
      from public.sessions s
      join public.commitments c on c.id = s.commitment_id
      join public.memberships m on m.id = s.membership_id and m.ended_at is null
      where s.starts_at <= now()
        and s.ends_at > now()
    ),
    candidates as (
      select distinct on (x.commitment_id)
        x.*,
        (now() at time zone x.tz)::date as local_date,
        (((now() at time zone x.tz)::date + time '19:00') at time zone x.tz) as fire_at
      from running x
      where x.tz is not null
      order by x.commitment_id, x.slot
    )
    select k.*
    from candidates k
    where k.fire_at <= now()
      and k.fire_at > now() - interval '1 hour'
      and k.fire_at >= k.starts_at
    order by k.user_id, k.commitment_id
  loop
    begin
      -- A locked week gets nothing.
      if now() >= private.week_lock_at(v_row.group_id, v_row.week_start) then
        continue;
      end if;

      v_session_id := null;

      if v_row.kind = 'commitment' and v_row.schedule_type = 'times_per_week' then
        select k.done_count, k.target into v_done, v_target
        from private.checkin_counts(v_row.commitment_id, v_row.week_start) k;
        if coalesce(v_target, 0) - coalesce(v_done, 0) <> (v_row.week_start + 7) - v_row.local_date then
          continue;
        end if;
        -- Already counted today: no nudge.
        if exists (
          select 1
          from private.counted_checkins(v_row.membership_id, v_row.week_start) k
          where k.commitment_id = v_row.commitment_id
            and (k.counted_at at time zone v_row.tz)::date = v_row.local_date
        ) then
          continue;
        end if;
        -- Already nudged today (a repeat tick): no second nudge.
        if exists (
          select 1
          from public.sessions s
          join public.notifications n on n.dedupe_key = 'nudge:' || s.id::text
          where s.commitment_id = v_row.commitment_id
            and s.week_start = v_row.week_start
            and (n.created_at at time zone v_row.tz)::date = v_row.local_date
        ) then
          continue;
        end if;
        -- An open session not nudged before (its dedupe key is still free).
        select s.id into v_session_id
        from public.sessions s
        where s.commitment_id = v_row.commitment_id
          and s.week_start = v_row.week_start
          and private.session_status(s) = 'open'
          and not exists (
            select 1 from public.notifications n where n.dedupe_key = 'nudge:' || s.id::text
          )
        order by
          exists (
            select 1 from public.freeze_requests f
            where f.session_id = s.id and f.status = 'pending'
          ),
          s.slot
        limit 1;
      elsif v_row.kind = 'task' then
        if v_row.deadline is distinct from v_row.local_date then
          continue;
        end if;
        select s.id into v_session_id
        from public.sessions s
        where s.id = v_row.session_id
          and private.session_status(s) = 'open';
      else
        select s.id into v_session_id
        from public.sessions s
        where s.id = v_row.session_id
          and private.session_status(s) = 'open';
      end if;

      if v_session_id is null then
        continue;
      end if;

      perform private.queue_notification(
        v_row.user_id,
        v_row.group_id,
        'nudge',
        null,
        null,
        null,
        v_session_id,
        null,
        pg_catalog.jsonb_build_object(
          'group_name', (select g.name from public.groups g where g.id = v_row.group_id),
          'activity_name', coalesce(
            v_row.task_name,
            (select coalesce(pa.name, ga.custom_name)
             from public.group_activities ga
             left join public.preset_activities pa on pa.key = ga.preset_key
             where ga.id = v_row.group_activity_id)
          )
        ),
        'nudge:' || v_session_id::text
      );
    exception when others then
      if v_error is null then
        v_error := 'nudge ' || v_row.commitment_id::text || ': ' || sqlerrm;
      end if;
    end;
  end loop;

  return v_error;
end;
$$;
revoke execute on function private.tick_step_6_nudges() from public, anon, authenticated;

-- 2. The tick (from 20261227000000_reminders.sql) with step 6 running reminders, then nudges.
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

  -- Step 6: reminders (Story 6.4), then the 19:00 nudge (Story 6.5). Always runs, whatever happened
  -- before it, and never blocks another step; each part runs in its own block, so one failing never
  -- stops the other; the first error is recorded as step 6 when no earlier step already recorded one.
  begin
    v_step_error := private.tick_step_6_reminders();
    if v_step_error is not null and v_error_step is null then
      v_error_step := 6;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    if v_error_step is null then
      v_error_step := 6;
      v_error := sqlerrm;
      v_error_at := now();
    end if;
  end;

  begin
    v_step_error := private.tick_step_6_nudges();
    if v_step_error is not null and v_error_step is null then
      v_error_step := 6;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    if v_error_step is null then
      v_error_step := 6;
      v_error := sqlerrm;
      v_error_at := now();
    end if;
  end;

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

  -- Push: ping push-send when rows wait (Story 6.3). Never blocks the heartbeat.
  begin
    perform private.ping_push_send();
  exception when others then
    raise warning 'proofy tick: ping_push_send failed: %', sqlerrm;
  end;

  -- Step 8: heartbeat. Always runs.
  begin
    perform private.tick_step_8_heartbeat(v_error_step, v_error, v_error_at);
  exception when others then
    raise warning 'proofy tick: heartbeat failed: %', sqlerrm;
  end;
end;
$$;
revoke execute on function private.tick() from public, anon, authenticated;
