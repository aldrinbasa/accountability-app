-- Reminders (Story 6.4, FR-33, FR-35, AD-2, AD-3, AD-6, AD-7, AD-10, AD-11, AD-14, AD-15, AD-16).
--
-- A member sets one or more times of day on a habit or task of theirs (at most 10). The times live
-- in `reminders`, written only by set_reminders (which keeps the rows of unchanged times, so a
-- reminder that already fired today does not fire again after an unrelated edit) and read by the
-- owner directly or through get_my_reminders (Me > Settings > My reminders, My plan, the Plan sheet).
--
-- Tick step 6 queues one `reminder` notification per reminder per member-local date through
-- private.queue_notification (dedupe_key `reminder:{reminder_id}:{local_date}`), only on a day it
-- still matters: the fire time `(day + local_time) at time zone tz` has passed and is under an hour
-- old (a staler one is dropped with no row), tz is the zone the week's sessions were built with
-- (private.member_time_zone for the session's week, DST-correct), the day lies inside a session
-- that is running now in a week that has not locked, and the membership is current. Fixed days: that
-- day's session is `open` (not done, not frozen). Times per week: counted check-ins are below the
-- week's target (frozen sessions already left out, private.checkin_counts); no session_id. Tasks:
-- the task's session is `open`, every day from the day it was added to its deadline. A fire time
-- before the session started or before the reminder was created does not fire. Reminders ignore
-- notification prefs. push-send (Story 6.3) pushes the rows on the next tick.
--
-- Additive only: one new table, a foreign key (and its index) on notifications.reminder_id (no row
-- has a reminder_id yet), new functions; the tick replaced in place with step 6 in its slot. The
-- routines call now() unqualified on purpose (pgTAP re-points their search_path at test_overrides so
-- tests.freeze_time moves the clock).

-- 1. Table
create table public.reminders (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  membership_id uuid not null references public.memberships (id) on delete cascade,
  commitment_id uuid not null references public.commitments (id) on delete cascade,
  -- Member-local time of day, minute precision.
  local_time time not null
    constraint reminders_local_time_minute_check
    check (extract(second from local_time) = 0),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint reminders_commitment_time_key unique (commitment_id, local_time)
);

create index reminders_group_id_idx on public.reminders (group_id);
create index reminders_membership_id_idx on public.reminders (membership_id);

create trigger reminders_set_updated_at
  before update on public.reminders
  for each row execute function private.set_updated_at();

-- 2. notifications.reminder_id now references reminders (a deleted reminder keeps its rows).
alter table public.notifications
  add constraint notifications_reminder_id_fkey
  foreign key (reminder_id) references public.reminders (id) on delete set null;

create index notifications_reminder_id_idx on public.notifications (reminder_id);

-- 3. Row level security: the owning member reads their rows; no client writes.
alter table public.reminders enable row level security;

create policy reminders_select_own
  on public.reminders
  for select
  to authenticated
  using (
    exists (
      select 1 from public.memberships m
      where m.id = reminders.membership_id
        and m.user_id = (select auth.uid())
    )
  );

revoke all on table public.reminders from public, anon, authenticated;
grant select on table public.reminders to authenticated;

-- 4. RPC: replace the caller's reminders on one habit or task (FR-33, AD-14). Checks in order:
--    signed in; the commitment row is locked FOR UPDATE; it is the caller's own in a current
--    membership (not_member, also for a missing id); it has not ended (commitment_ended: a habit that
--    is no longer active, a task whose session has ended); at most 10 distinct times (rate_limited).
--    Times are cut to the minute; nulls and duplicates are dropped. Rows of times that stay keep their
--    id and created_at; removed times are deleted; new ones inserted. An empty or null list removes
--    every reminder.
create or replace function public.set_reminders(p_commitment_id uuid, p_times time[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_c public.commitments;
  v_times time[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  select c.* into v_c
  from public.commitments c
  where c.id = p_commitment_id
  for update;

  if v_c.id is null
     or v_c.user_id <> v_uid
     or not exists (
       select 1 from public.memberships m
       where m.id = v_c.membership_id
         and m.user_id = v_uid
         and m.group_id = v_c.group_id
         and m.ended_at is null
     ) then
    raise exception 'not_member';
  end if;

  if v_c.kind = 'commitment' and not private.commitment_is_active(v_c) then
    raise exception 'commitment_ended';
  end if;

  if v_c.kind = 'task' and not exists (
    select 1 from public.sessions s
    where s.commitment_id = v_c.id
      and s.ends_at > now()
  ) then
    raise exception 'commitment_ended';
  end if;

  select coalesce(pg_catalog.array_agg(x.t order by x.t), '{}'::time[]) into v_times
  from (
    select distinct pg_catalog.make_time(
      extract(hour from t)::integer, extract(minute from t)::integer, 0) as t
    from pg_catalog.unnest(coalesce(p_times, '{}'::time[])) as u(t)
    where t is not null
  ) x;

  if pg_catalog.cardinality(v_times) > 10 then
    raise exception 'rate_limited';
  end if;

  delete from public.reminders r
  where r.commitment_id = v_c.id
    and not (r.local_time = any (v_times));

  -- created_at from now() (not the column default), so the step 6 "created before the fire time"
  -- rule follows the same clock as the tick.
  insert into public.reminders (group_id, membership_id, commitment_id, local_time, created_at, updated_at)
  select v_c.group_id, v_c.membership_id, v_c.id, t, now(), now()
  from pg_catalog.unnest(v_times) as u(t)
  on conflict (commitment_id, local_time) do nothing;
end;
$$;
revoke execute on function public.set_reminders(uuid, time[]) from public, anon, authenticated;
grant execute on function public.set_reminders(uuid, time[]) to authenticated;

-- 5. RPC: every reminder of the caller in their current groups, on habits that are still active
--    and tasks whose session has not ended (Me > Settings > My reminders, My plan, the Plan sheet).
--    Title = the task's name or the activity's name. Ordered by group name, title, time.
create or replace function public.get_my_reminders()
returns table (
  reminder_id uuid,
  group_id uuid,
  group_name text,
  commitment_id uuid,
  kind text,
  preset_key text,
  title text,
  local_time text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  return query
  select
    r.id,
    g.id,
    g.name,
    c.id,
    c.kind,
    ga.preset_key,
    coalesce(c.name, pa.name, ga.custom_name),
    pg_catalog.to_char(r.local_time, 'HH24:MI')
  from public.reminders r
  join public.commitments c on c.id = r.commitment_id
  join public.memberships m on m.id = c.membership_id
  join public.groups g on g.id = c.group_id
  join public.group_activities ga on ga.id = c.group_activity_id
  left join public.preset_activities pa on pa.key = ga.preset_key
  where m.user_id = v_uid
    and m.ended_at is null
    and (
      (c.kind = 'commitment' and private.commitment_is_active(c))
      or (c.kind = 'task' and exists (
        select 1 from public.sessions s
        where s.commitment_id = c.id
          and s.ends_at > now()
      ))
    )
  order by
    pg_catalog.lower(g.name), g.id,
    pg_catalog.lower(coalesce(c.name, pa.name, ga.custom_name)), c.id,
    r.local_time;
end;
$$;
revoke execute on function public.get_my_reminders() from public, anon, authenticated;
grant execute on function public.get_my_reminders() to authenticated;

-- 6. Tick step 6: reminders. Candidates: each reminder of a current membership with a session of its
--    commitment running now (starts_at <= now() < ends_at), for the member-local today and yesterday
--    (yesterday only matters for a catch-up just after midnight) inside that session's days. One
--    candidate per reminder and day (times per week has a row per slot). A fire time older than an
--    hour, in the future, before the session started or before the reminder was created is skipped,
--    as is one already queued (dedupe_key). Then per candidate: the week has not locked, and the
--    schedule rule holds. Each candidate runs in its own block, so one bad row never stops the rest;
--    the first error is returned (the tick records it).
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
revoke execute on function private.tick_step_6_reminders() from public, anon, authenticated;

-- 7. The tick (from 20261226000000_push_send.sql) with step 6 in its slot, before step 7.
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

  -- Step 6: reminders (Story 6.4; Story 6.5 adds the nudge here). Always runs, whatever happened
  -- before it, and never blocks another step; its error is recorded as step 6 when no earlier step
  -- already recorded one.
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
