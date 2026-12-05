-- Epic 6 retro fixes (F2, Q10, D4; Aldrin 2026-12-05; spec-epic-6-retro-fixes.md).
--
-- 1. overturn_ruling (F2, Q2): after the Epic 5 retro freeze cancel, the check-in's owner gets one
--    `vote_results` row (target `checkin`, dedupe `overturn:{challenge_id}:{owner}`, params
--    `group_name`, `role` owner, `owner_name`, `activity_name`, `outcome` counts, `overturn` true,
--    `freeze_cancelled` true when an approved freeze on the session was cancelled). The freeze
--    requester is always the owner, so that is the only new row. The challenge's earlier result
--    rows (owner, challenger) and each cancelled approved freeze's result row get
--    `params.overturned = true` in place (no read change, no re-push; a row still pending its push
--    becomes skipped); the copy table reads them as overturned. Prefs apply through queue_notification ("Vote results" off: push_wanted false).
-- 2. Tick step 6 reminders (Q10): a times-per-week reminder does not fire on a member-local day
--    with a counted check-in for that habit (private.counted_checkins, the nudge's rule).
-- 3. Tick step 1 (D4 cleanup): the week's lock time through private.week_lock_at instead of its
--    inline copy (same rule: group_weeks.lock_at, else Thursday 00:00 group time after the week).
--
-- Additive only: three functions replaced in place (same signatures, no public type change); tick()
-- calls the steps by name and is not redefined; grants restated. The routines call now()
-- unqualified on purpose (pgTAP re-points their search_path at test_overrides so tests.freeze_time
-- moves the clock).

-- 1. RPC: overturn a Fake ruling (from 20261223000000_epic_5_retro.sql), plus its notifications.
create or replace function public.overturn_ruling(p_challenge_id uuid)
returns table (overturn_id uuid, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_ch public.challenges;
  v_checkin public.checkins;
  v_now timestamptz := now();
  v_id uuid;
  v_session_id uuid;
  v_cancelled_approved uuid[] := '{}';
  v_commitment public.commitments;
  v_title text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  select ch.* into v_ch
  from public.challenges ch
  where ch.id = p_challenge_id
  for update;

  if v_ch.id is null or not private.is_current_member(v_ch.group_id, v_uid) then
    raise exception 'not_member';
  end if;

  if not private.is_admin(v_ch.group_id) then
    raise exception 'not_admin';
  end if;

  if v_ch.status <> 'fake' then
    raise exception 'not_fake_ruling';
  end if;

  if exists (select 1 from public.overturns o where o.challenge_id = v_ch.id) then
    raise exception 'already_overturned';
  end if;

  if v_ch.subject_user_id = v_uid then
    raise exception 'own_checkin';
  end if;

  if not private.is_current_member(v_ch.group_id, v_ch.subject_user_id) then
    raise exception 'not_member';
  end if;

  if v_now >= private.checkin_lock_at(v_ch.checkin_id) then
    raise exception 'week_locked';
  end if;

  select c.* into v_checkin from public.checkins c where c.id = v_ch.checkin_id;

  -- The lock request_freeze and post_checkin share: no freeze request on this commitment can be
  -- made or matched while the overturn decides its session.
  perform 1 from public.commitments cm where cm.id = v_checkin.commitment_id for update;

  begin
    insert into public.overturns (group_id, challenge_id, admin_id, created_at, updated_at)
    values (v_ch.group_id, v_ch.id, v_uid, v_now, v_now)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'already_overturned';
  end;

  -- Epic 5 retro (F1): the session reads done again, so any pending or approved freeze on it is
  -- cancelled (never done and frozen). Row locks order this with close_vote: a freeze it approves
  -- first is cancelled here; one cancelled here is left alone by it.
  v_session_id := v_checkin.session_id;
  if v_session_id is not null then
    -- Epic 6 retro (F2): the approved ones are remembered first, for their result rows below.
    -- Lock the rows first: a close_vote approving one right now commits before this goes on, and
    -- the select below (a new snapshot) then sees it approved.
    perform 1 from public.freeze_requests f
    where f.session_id = v_session_id
      and f.status in ('pending', 'approved')
    for update;

    select coalesce(pg_catalog.array_agg(f.id), '{}') into v_cancelled_approved
    from public.freeze_requests f
    where f.session_id = v_session_id
      and f.status = 'approved';

    update public.freeze_requests f
    set status = 'cancelled',
        closed_at = coalesce(f.closed_at, v_now),
        cancel_reason = 'overturned',
        cancelled_by = v_uid
    where f.session_id = v_session_id
      and f.status in ('pending', 'approved');
  end if;

  insert into public.feed_events (group_id, kind, actor_id, subject_id, payload, created_at, updated_at)
  values (
    v_ch.group_id, 'overturn', v_uid, v_ch.subject_user_id,
    pg_catalog.jsonb_build_object(
      'challenge_id', v_ch.id,
      'checkin_id', v_ch.checkin_id,
      'actor_name', (select p.display_name from public.profiles p where p.id = v_uid),
      'subject_name', (select p.display_name from public.profiles p where p.id = v_ch.subject_user_id),
      'commitment_id', v_checkin.commitment_id
    ),
    v_now, v_now
  );

  -- Epic 6 retro (F2, Aldrin Q2): the owner hears the ruling was overturned, under "Vote results"
  -- (queue_notification applies the pref). The freeze requester is always the owner (request_freeze
  -- takes only the caller's own habit), so a cancelled approved freeze is one more sentence on the
  -- same row, never a second push. The earlier result rows of this challenge (owner, challenger)
  -- and of each cancelled approved freeze get params.overturned in place (read state and push
  -- status untouched, no new push), so the bell no longer reads wrong. The challenger gets no new
  -- row.
  select cm.* into v_commitment from public.commitments cm where cm.id = v_checkin.commitment_id;
  select coalesce(pa.name, ga.custom_name) into v_title
  from public.group_activities ga
  left join public.preset_activities pa on pa.key = ga.preset_key
  where ga.id = v_commitment.group_activity_id;
  if v_commitment.kind = 'task' then
    v_title := coalesce(v_commitment.name, v_title);
  end if;

  perform private.queue_notification(
    v_ch.subject_user_id, v_ch.group_id, 'vote_results', 'checkin', v_ch.checkin_id, null, null, null,
    pg_catalog.jsonb_build_object(
      'group_name', (select g.name from public.groups g where g.id = v_ch.group_id),
      'role', 'owner',
      'owner_name', (select p.display_name from public.profiles p where p.id = v_ch.subject_user_id),
      'activity_name', v_title,
      'outcome', 'counts',
      'overturn', true,
      'freeze_cancelled', pg_catalog.cardinality(v_cancelled_approved) > 0
    ),
    'overturn:' || v_ch.id::text || ':' || v_ch.subject_user_id::text
  );

  update public.notifications n
  set params = n.params || '{"overturned": true}'::jsonb,
      -- Not pushed yet: never pushed now (the new row is the one push), only listed.
      push_status = case when n.push_status = 'pending' then 'skipped' else n.push_status end
  where n.type = 'vote_results'
    and (
      n.dedupe_key in (
        'result:' || v_ch.id::text || ':' || v_ch.subject_user_id::text,
        'result:' || v_ch.id::text || ':' || v_ch.challenger_id::text
      )
      or n.dedupe_key in (
        select 'result:' || f.id::text || ':' || f.requester_id::text
        from public.freeze_requests f
        where f.id = any (v_cancelled_approved)
      )
    )
    and not (n.params ? 'overturned');

  return query select v_id, v_now;
end;
$$;

-- 2. Tick step 6: reminders (from 20261227000000_reminders.sql), plus the counted-today skip for a
--    times-per-week habit.
create or replace function private.tick_step_6_reminders()
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_row record;
  v_session public.sessions;
  v_done integer;
  v_target integer;
  v_error text;
begin
  for v_row in
    with running as (
      select
        r.id as reminder_id,
        r.local_time,
        r.created_at as reminder_created_at,
        c.id as commitment_id,
        c.kind,
        c.schedule_type,
        c.name as task_name,
        c.group_id,
        c.user_id,
        c.membership_id,
        c.group_activity_id,
        s.id as session_id,
        s.week_start,
        s.slot,
        s.starts_at,
        s.ends_at,
        private.member_time_zone(c.user_id, s.week_start) as tz
      from public.reminders r
      join public.commitments c on c.id = r.commitment_id
      join public.memberships m on m.id = c.membership_id and m.ended_at is null
      join public.sessions s on s.commitment_id = c.id and s.membership_id = m.id
      where s.starts_at <= now()
        and s.ends_at > now()
    ),
    candidates as (
      select distinct on (x.reminder_id, d.day)
        x.*,
        d.day as local_date,
        ((d.day + x.local_time) at time zone x.tz) as fire_at
      from running x
      cross join lateral (
        select (now() at time zone x.tz)::date as day
        union all
        select (now() at time zone x.tz)::date - 1
      ) d
      where x.tz is not null
        and d.day >= (x.starts_at at time zone x.tz)::date
        and d.day <= ((x.ends_at - interval '1 microsecond') at time zone x.tz)::date
      order by x.reminder_id, d.day, x.slot
    )
    select k.*
    from candidates k
    where k.fire_at <= now()
      and k.fire_at > now() - interval '1 hour'
      and k.fire_at >= k.starts_at
      and k.fire_at >= k.reminder_created_at
      and not exists (
        select 1 from public.notifications n
        where n.dedupe_key = 'reminder:' || k.reminder_id::text || ':' || k.local_date::text
      )
    order by k.fire_at, k.reminder_id
  loop
    begin
      -- A locked week gets nothing.
      if now() >= private.week_lock_at(v_row.group_id, v_row.week_start) then
        continue;
      end if;

      if v_row.kind = 'commitment' and v_row.schedule_type = 'times_per_week' then
        select k.done_count, k.target into v_done, v_target
        from private.checkin_counts(v_row.commitment_id, v_row.week_start) k;
        if coalesce(v_done, 0) >= coalesce(v_target, 0) then
          continue;
        end if;
        -- Epic 6 retro (Q10): a counted check-in for this habit on the reminder's local day means
        -- no reminder that day (the nudge's rule); it fires again the next day.
        if exists (
          select 1
          from private.counted_checkins(v_row.membership_id, v_row.week_start) k
          where k.commitment_id = v_row.commitment_id
            and (k.counted_at at time zone v_row.tz)::date = v_row.local_date
        ) then
          continue;
        end if;
      else
        select s.* into v_session from public.sessions s where s.id = v_row.session_id;
        if v_session.id is null or private.session_status(v_session) <> 'open' then
          continue;
        end if;
      end if;

      perform private.queue_notification(
        v_row.user_id,
        v_row.group_id,
        'reminder',
        null,
        null,
        null,
        case
          when v_row.kind = 'commitment' and v_row.schedule_type = 'times_per_week' then null
          else v_row.session_id
        end,
        v_row.reminder_id,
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
        'reminder:' || v_row.reminder_id::text || ':' || v_row.local_date::text
      );
    exception when others then
      if v_error is null then
        v_error := 'reminder ' || v_row.reminder_id::text || ': ' || sqlerrm;
      end if;
    end;
  end loop;

  return v_error;
end;
$$;

-- 3. Tick step 1: sessions (from 20261121000000_tick.sql), the lock time through week_lock_at.
create or replace function private.tick_step_1_sessions()
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_c record;
  v_week date;
  v_last date;
  v_tz text;
  v_version public.commitment_versions;
  v_last_day date;
  v_count smallint;
  v_error text;
begin
  -- a) Group weeks.
  begin
    perform private.ensure_group_week(x.group_id, x.week_start)
    from (
      select
        g.id as group_id,
        private.week_start_of(
          now(),
          private.group_time_zone(g.id, private.week_start_of(now(), private.group_time_zone(g.id, null)))
        ) as week_start
      from public.groups g
    ) x
    where not exists (
      select 1 from public.group_weeks gw
      where gw.group_id = x.group_id and gw.week_start = x.week_start
    );
  exception when others then
    v_error := 'group weeks: ' || sqlerrm;
  end;

  -- b) Sessions. The prefilter only drops commitments with nothing due anywhere yet: no member's
  --    current week can be later than the week in the zone furthest ahead (UTC+14). Commitments past
  --    their end (ends_after_week_start, or the latest version's end date) have nothing left.
  for v_c in
    select
      c.id,
      c.group_id,
      c.membership_id,
      c.user_id,
      c.ends_after_week_start,
      coalesce(c.sessions_through + 7, f.first_week) as next_week
    from public.commitments c
    join public.memberships m on m.id = c.membership_id and m.ended_at is null
    cross join lateral (
      select min(cv.effective_week_start) as first_week
      from public.commitment_versions cv
      where cv.commitment_id = c.id
    ) f
    cross join lateral (
      select cv.end_date as latest_end_date
      from public.commitment_versions cv
      where cv.commitment_id = c.id
      order by cv.effective_week_start desc
      limit 1
    ) l
    where c.kind = 'commitment'
      and f.first_week is not null
      and coalesce(c.sessions_through + 7, f.first_week) <= private.week_start_of(now(), 'Pacific/Kiritimati')
      and (c.ends_after_week_start is null or coalesce(c.sessions_through + 7, f.first_week) <= c.ends_after_week_start)
      and (l.latest_end_date is null or coalesce(c.sessions_through + 7, f.first_week) <= l.latest_end_date)
    order by c.id
  loop
    begin
      v_week := v_c.next_week;
      v_last := null;

      loop
        v_tz := private.member_time_zone(v_c.user_id, v_week);
        -- Not yet the member's Monday 00:00 for this week.
        exit when v_tz is null or private.local_start(v_week, v_tz) > now();
        -- Ended: nothing from here on.
        exit when v_c.ends_after_week_start is not null and v_week > v_c.ends_after_week_start;

        -- The version with the latest effective_week_start <= this week (all nulls when none).
        select cv.* into v_version
        from public.commitment_versions cv
        where cv.commitment_id = v_c.id
          and cv.effective_week_start <= v_week
        order by cv.effective_week_start desc
        limit 1;

        if private.week_lock_at(v_c.group_id, v_week) > now()
           and v_version.id is not null
           and (v_version.end_date is null or v_version.end_date >= v_week) then
          perform private.ensure_group_week(v_c.group_id, v_week);

          -- The last day of this week with a session (the end date when it falls inside the week).
          v_last_day := least(v_week + 6, coalesce(v_version.end_date, v_week + 6));

          if v_version.days is not null then
            insert into public.sessions
              (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
            select
              v_c.group_id, v_c.membership_id, v_c.user_id, v_c.id, v_week, d.weekday,
              private.local_start(v_week + (d.weekday::integer - 1), v_tz),
              private.local_start(v_week + d.weekday::integer, v_tz)
            from pg_catalog.unnest(v_version.days) as d(weekday)
            where v_week + (d.weekday::integer - 1) <= v_last_day
            on conflict (commitment_id, week_start, slot) do nothing;
          else
            -- A week cut short by the end date gets the pro-rated target (the only place the tick
            -- computes it); every row covers the days up to the end date.
            if v_last_day < v_week + 6 then
              v_count := private.prorated_target(v_version.target, (v_last_day - v_week + 1)::smallint);
            else
              v_count := v_version.target;
            end if;

            insert into public.sessions
              (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
            select
              v_c.group_id, v_c.membership_id, v_c.user_id, v_c.id, v_week, s.slot::smallint,
              private.local_start(v_week, v_tz),
              private.local_start(v_last_day + 1, v_tz)
            from pg_catalog.generate_series(1, v_count::integer) as s(slot)
            on conflict (commitment_id, week_start, slot) do nothing;
          end if;
        end if;

        v_last := v_week;
        v_week := v_week + 7;
      end loop;

      if v_last is not null then
        update public.commitments
        set sessions_through = v_last
        where id = v_c.id;
      end if;
    exception when others then
      if v_error is null then
        v_error := 'commitment ' || v_c.id::text || ': ' || sqlerrm;
      end if;
    end;
  end loop;

  return v_error;
end;
$$;

-- 4. Grants (AD-16), restated. overturn_ruling is a client RPC; the tick steps are not.
revoke execute on function public.overturn_ruling(uuid) from public, anon;
grant execute on function public.overturn_ruling(uuid) to authenticated;
revoke execute on function private.tick_step_6_reminders() from public, anon, authenticated;
revoke execute on function private.tick_step_1_sessions() from public, anon, authenticated;
