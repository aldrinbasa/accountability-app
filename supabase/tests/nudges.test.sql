-- 19:00 nudge (Story 6.5): tick step 6's nudge. Fixed days open / done / frozen / freeze pending,
-- times per week at-risk equality true and false (also with a freeze-lowered target), the
-- counted-today exclusion, a repeat tick, a task's deadline day vs an earlier day and one added after
-- 19:00, the 1 h stale drop, before 19:00, a DST-change day, a member in a non-UTC zone, two groups,
-- a waiting group, an ended membership, a locked week, the tick running the nudge, and rows kept
-- after the day.
--
-- Cast: alice (Europe/London) creates "Crew" (London) and "Solo" (London, waiting); bob
-- (Pacific/Auckland) and dave (Europe/London) join Crew. Commitments, versions and sessions are
-- written directly (as the table owner), sessions in the member's zone; check-ins and freezes too.
-- The clock is frozen with tests.freeze_time; the routines that read it get their search_path
-- pointed at test_overrides. November 2026: GMT in London (UTC+0), NZDT in Auckland (UTC+13);
-- week D = Mon 16 Nov. March 2026: London springs forward on Sun 29 Mar (GMT -> BST).
begin;
select plan(49);
-- Rows that existed before this file (a restored copy of real data, daily-ops restore check) stay out
-- of the global counts below.
create temp table pre_groups as select id from public.groups;

select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');
select tests.create_supabase_user('dave');

-- ===== Shape =====
select ok(
  (select bool_and('search_path=""' = any (p.proconfig)) from pg_catalog.pg_proc p
   where p.oid in ('private.tick_step_6_nudges()'::regprocedure, 'private.tick()'::regprocedure)),
  'the nudge step and the tick pin search_path to empty'
);
select ok(
  not has_function_privilege('authenticated', 'private.tick_step_6_nudges()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.tick_step_6_nudges()', 'EXECUTE')
  and not has_function_privilege('public', 'private.tick_step_6_nudges()', 'EXECUTE'),
  'no client role can execute private.tick_step_6_nudges'
);
select ok(
  (select pg_catalog.strpos(p.prosrc, 'private.tick_step_6_reminders()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_6_nudges()')
          and pg_catalog.strpos(p.prosrc, 'private.tick_step_6_nudges()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_7_retention()')
   from pg_catalog.pg_proc p where p.oid = 'private.tick()'::regprocedure),
  'tick runs the nudge after the reminders and before step 7'
);

-- ===== Fixtures =====
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'Europe/London');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'Pacific/Auckland');
select tests.authenticate_as('dave');
select public.save_profile('Dave', 'Europe/London');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.g1', public.create_group('Crew')::text, true);
select pg_catalog.set_config('test.g2', public.create_group('Solo')::text, true);
select pg_catalog.set_config('test.c1', (select code from public.create_invite(current_setting('test.g1')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.c1'));
select tests.authenticate_as('dave');
select public.join_group(current_setting('test.c1'));

reset role;
alter function private.tick_step_6_nudges() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_6_reminders() set search_path = test_overrides, pg_catalog;
alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function private.tick() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_1_sessions() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_2_time_zones() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_3_close_votes() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_4_misses() set search_path = test_overrides, pg_catalog;
alter function private.lock_due_weeks() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_7_retention() set search_path = test_overrides, pg_catalog;
alter function private.ping_push_send() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_8_heartbeat(smallint, text, timestamptz) set search_path = test_overrides, pg_catalog;
-- Rows are stamped with the frozen clock (the repeat guard reads created_at's local day).
alter table public.notifications alter column created_at set default test_overrides.now();

-- A habit with one version, written directly. p_days null = times per week with p_target.
create function pg_temp.add_plan(p_user text, p_group text, p_preset text, p_days smallint[],
                                 p_target smallint, p_first date, p_ends_after date default null)
returns uuid
language plpgsql
as $$
declare
  v_uid uuid := tests.get_supabase_uid(p_user);
  v_group uuid := current_setting('test.' || p_group)::uuid;
  v_activity uuid;
  v_membership uuid;
  v_id uuid;
begin
  insert into public.group_activities (group_id, preset_key, created_by)
  values (v_group, p_preset, v_uid)
  on conflict do nothing;
  select ga.id into v_activity from public.group_activities ga
  where ga.group_id = v_group and ga.preset_key = p_preset;
  select m.id into v_membership from public.memberships m
  where m.group_id = v_group and m.user_id = v_uid and m.ended_at is null;
  insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, schedule_type,
                                  ends_after_week_start)
  values (v_group, v_membership, v_uid, 'commitment', v_activity,
          case when p_days is null then 'times_per_week' else 'fixed_days' end, p_ends_after)
  returning id into v_id;
  insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days, target)
  values (v_id, v_group, p_first, p_days, case when p_days is null then p_target end);
  return v_id;
end;
$$;

-- One session of a commitment: slot, days [p_from, p_to] in the owner's zone for that week.
create function pg_temp.add_session(p_commitment uuid, p_week date, p_slot smallint, p_from date, p_to date)
returns uuid
language plpgsql
as $$
declare
  v_c public.commitments;
  v_tz text;
  v_id uuid;
begin
  select c.* into v_c from public.commitments c where c.id = p_commitment;
  v_tz := private.member_time_zone(v_c.user_id, p_week);
  insert into public.sessions (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
  values (v_c.group_id, v_c.membership_id, v_c.user_id, v_c.id, p_week, p_slot,
          private.local_start(p_from, v_tz), private.local_start(p_to + 1, v_tz))
  returning id into v_id;
  return v_id;
end;
$$;

-- A fixed-days habit's sessions for one week (one per day).
create function pg_temp.add_day_sessions(p_commitment uuid, p_week date, p_days smallint[])
returns void
language sql
as $$
  select pg_temp.add_session(p_commitment, p_week, d, p_week + (d - 1), p_week + (d - 1))
  from pg_catalog.unnest(p_days) as u(d);
$$;

-- A task added at p_added, due p_deadline, with its slot 0 session (as add_task writes it).
create function pg_temp.add_task(p_user text, p_group text, p_preset text, p_name text,
                                 p_deadline date, p_added timestamptz)
returns uuid
language plpgsql
as $$
declare
  v_uid uuid := tests.get_supabase_uid(p_user);
  v_group uuid := current_setting('test.' || p_group)::uuid;
  v_tz text := private.member_time_zone(v_uid, p_deadline - (extract(isodow from p_deadline)::integer - 1));
  v_activity uuid;
  v_membership uuid;
  v_id uuid;
begin
  insert into public.group_activities (group_id, preset_key, created_by)
  values (v_group, p_preset, v_uid)
  on conflict do nothing;
  select ga.id into v_activity from public.group_activities ga
  where ga.group_id = v_group and ga.preset_key = p_preset;
  select m.id into v_membership from public.memberships m
  where m.group_id = v_group and m.user_id = v_uid and m.ended_at is null;
  insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, name, deadline,
                                  deadline_day_starts_at)
  values (v_group, v_membership, v_uid, 'task', v_activity, p_name, p_deadline,
          private.local_start(p_deadline, v_tz))
  returning id into v_id;
  insert into public.sessions (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
  values (v_group, v_membership, v_uid, v_id, p_deadline - (extract(isodow from p_deadline)::integer - 1), 0,
          p_added, private.local_start(p_deadline + 1, v_tz));
  return v_id;
end;
$$;

-- A counted check-in on a session at p_at.
create function pg_temp.check_in(p_session uuid, p_at timestamptz)
returns void
language sql
as $$
  insert into public.checkins (id, group_id, user_id, commitment_id, session_id, captured_at, received_at,
                               counted_at, is_late)
  select pg_catalog.gen_random_uuid(), s.group_id, s.user_id, s.commitment_id, s.id, p_at, p_at, p_at, false
  from public.sessions s where s.id = p_session;
$$;

-- An approved freeze on a session.
create function pg_temp.freeze(p_session uuid)
returns void
language sql
as $$
  insert into public.freeze_requests (group_id, requester_id, commitment_id, session_id, week_start, reason,
                                      opened_at, closes_at, closed_at, status)
  select s.group_id, s.user_id, s.commitment_id, s.id, s.week_start, 'flu', now(), now(), now(), 'approved'
  from public.sessions s where s.id = p_session;
$$;

-- A pending freeze on a session.
create function pg_temp.freeze_pending(p_session uuid)
returns void
language sql
as $$
  insert into public.freeze_requests (group_id, requester_id, commitment_id, session_id, week_start, reason,
                                      opened_at, closes_at, status)
  select s.group_id, s.user_id, s.commitment_id, s.id, s.week_start, 'flu', now(), now() + interval '5 days', 'pending'
  from public.sessions s where s.id = p_session;
$$;

-- A commitment's session by slot in a week (week D by default).
create function pg_temp.sid(p_commitment text, p_slot smallint, p_week date default '2026-11-16')
returns uuid
language sql
as $$
  select s.id from public.sessions s
  where s.commitment_id = current_setting('test.' || p_commitment)::uuid and s.slot = p_slot
    and s.week_start = p_week;
$$;

-- Whether a nudge was queued for a session.
create function pg_temp.nudged(p_session uuid)
returns boolean
language sql
as $$
  select exists (select 1 from public.notifications n where n.dedupe_key = 'nudge:' || p_session::text);
$$;

-- Nudge rows of a commitment.
create function pg_temp.nudges(p_commitment text)
returns integer
language sql
as $$
  select count(*)::integer from public.notifications n
  join public.sessions s on s.id = n.session_id
  where n.type = 'nudge' and s.commitment_id = current_setting('test.' || p_commitment)::uuid;
$$;

-- Week D. a1: alice, Crew, Gym every day. a2: alice, Crew, Study 3 times per week. a5: alice, Crew,
-- Meditate 3 times per week (one row frozen later). s1: alice, Solo (waiting), Read every day.
-- d1: dave, Crew, Walk every day (he leaves). b1/b2: bob (Auckland), Yoga Tue, Run Wed.
-- t1: alice's task due Thu, added Tue 10:00.
select tests.freeze_time('2026-11-16 06:00:00+00');
select pg_catalog.set_config('test.a1', pg_temp.add_plan('alice', 'g1', 'gym', array[1, 2, 3, 4, 5, 6, 7]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.a1')::uuid, '2026-11-16', array[1, 2, 3, 4, 5, 6, 7]::smallint[]);
select pg_catalog.set_config('test.a2', pg_temp.add_plan('alice', 'g1', 'study', null, 3::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a2')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 3) s;
select pg_catalog.set_config('test.a5', pg_temp.add_plan('alice', 'g1', 'meditate', null, 3::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a5')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 3) s;
select pg_catalog.set_config('test.s1', pg_temp.add_plan('alice', 'g2', 'read', array[1, 2, 3, 4, 5, 6, 7]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.s1')::uuid, '2026-11-16', array[1, 2, 3, 4, 5, 6, 7]::smallint[]);
select pg_catalog.set_config('test.d1', pg_temp.add_plan('dave', 'g1', 'walk', array[1, 2, 3, 4, 5, 6, 7]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.d1')::uuid, '2026-11-16', array[1, 2, 3, 4, 5, 6, 7]::smallint[]);
select pg_catalog.set_config('test.b1', pg_temp.add_plan('bob', 'g1', 'yoga', array[2]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.b1')::uuid, '2026-11-16', array[2]::smallint[]);
select pg_catalog.set_config('test.b2', pg_temp.add_plan('bob', 'g1', 'run', array[3]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.b2')::uuid, '2026-11-16', array[3]::smallint[]);
select tests.authenticate_as('dave');
select public.leave_group(current_setting('test.g1')::uuid);
reset role;

-- ===== Mon 16 Nov =====
select tests.freeze_time('2026-11-16 18:55:00+00');
select is(private.tick_step_6_nudges(), null, 'the nudge step runs without error');
select ok(not pg_temp.nudged(pg_temp.sid('a1', 1::smallint)), 'no nudge before 19:00');

select tests.freeze_time('2026-11-16 19:05:00+00');
select is(private.tick_step_6_nudges(), null, 'the nudge step runs without error at 19:05');
select is(
  (select row(n.user_id = tests.get_supabase_uid('alice'), n.group_id::text = current_setting('test.g1'), n.type,
              n.params, n.push_status, n.target_kind, n.reminder_id)::text
   from public.notifications n where n.dedupe_key = 'nudge:' || pg_temp.sid('a1', 1::smallint)::text),
  '(t,t,nudge,"{""group_name"": ""Crew"", ""activity_name"": ""Gym""}",pending,,)',
  'an open fixed-days session gets one pending nudge naming its group and activity');
select is(
  (select n.session_id from public.notifications n where n.dedupe_key = 'nudge:' || pg_temp.sid('a1', 1::smallint)::text),
  pg_temp.sid('a1', 1::smallint), 'the nudge carries the session_id');
select is(
  (select string_agg(n.params ->> 'group_name', ',' order by n.params ->> 'group_name')
   from public.notifications n
   where n.user_id = tests.get_supabase_uid('alice') and n.type = 'nudge'),
  'Crew,Solo', 'two groups: one row each, each naming its group (a waiting group nudges as usual)');
select is(
  (select n.group_id::text from public.notifications n where n.dedupe_key = 'nudge:' || pg_temp.sid('s1', 1::smallint)::text),
  current_setting('test.g2'), 'the waiting group''s row belongs to that group');
select ok(not exists (select 1 from public.notifications n where n.user_id = tests.get_supabase_uid('dave')),
  'a member whose membership ended gets none');
select is(pg_temp.nudges('a2'), 0, 'times per week, Mon: 3 needed, 7 days left: no nudge');

select tests.freeze_time('2026-11-16 19:20:00+00');
select private.tick_step_6_nudges();
select is((select count(*)::integer from public.notifications n where n.type = 'nudge' and n.group_id not in (select id from pre_groups)), 2,
  'a repeated tick queues no second row');

-- ===== Tue 17 Nov =====
-- bob's Tuesday 19:00 in Auckland (NZDT, UTC+13) = Tue 17 Nov 06:00 UTC.
select tests.freeze_time('2026-11-17 05:55:00+00');
select private.tick_step_6_nudges();
select ok(not pg_temp.nudged(pg_temp.sid('b1', 2::smallint)), 'not before the member''s local 19:00');
select tests.freeze_time('2026-11-17 06:05:00+00');
select private.tick_step_6_nudges();
select ok(pg_temp.nudged(pg_temp.sid('b1', 2::smallint)), 'a non-UTC member is nudged at their local 19:00');

-- t1: task added Tue 10:00, due Thu. a1 Tue: done at noon.
select tests.freeze_time('2026-11-17 10:00:00+00');
select pg_catalog.set_config('test.t1', pg_temp.add_task('alice', 'g1', 'groceries', 'Grocery run', '2026-11-19', '2026-11-17 10:00+00')::text, true);
select pg_temp.check_in(pg_temp.sid('a1', 2::smallint), '2026-11-17 12:00+00');
-- Solo's week locks (group_weeks) at Tue 00:00.
insert into public.group_weeks (group_id, week_start, lock_at)
values (current_setting('test.g2')::uuid, '2026-11-16', '2026-11-17 00:00+00')
on conflict (group_id, week_start) do update set lock_at = excluded.lock_at;
select tests.freeze_time('2026-11-17 19:05:00+00');
select private.tick_step_6_nudges();
select ok(not pg_temp.nudged(pg_temp.sid('a1', 2::smallint)), 'a done session gets no nudge');
select ok(not pg_temp.nudged(pg_temp.sid('s1', 2::smallint)), 'a locked week gets no nudge');
select ok(not pg_temp.nudged(pg_temp.sid('t1', 0::smallint)), 'a task gets none before its deadline day');

-- ===== Wed 18 Nov =====
-- bob's Wednesday 19:00 NZDT = Wed 06:00 UTC; the tick was paused until 20:01 NZDT.
select tests.freeze_time('2026-11-18 07:01:00+00');
select private.tick_step_6_nudges();
select ok(not pg_temp.nudged(pg_temp.sid('b2', 3::smallint)), 'a tick paused past 20:00 writes no nudge for that day');
select tests.freeze_time('2026-11-18 07:30:00+00');
select private.tick_step_6_nudges();
select ok(not pg_temp.nudged(pg_temp.sid('b2', 3::smallint)), 'nor later that day (20:30 in Auckland)');
select pg_temp.freeze(pg_temp.sid('a1', 3::smallint));
select tests.freeze_time('2026-11-18 19:05:00+00');
select private.tick_step_6_nudges();
select ok(not pg_temp.nudged(pg_temp.sid('a1', 3::smallint)), 'a frozen session gets no nudge');

-- ===== Thu 19 Nov =====
select pg_temp.freeze_pending(pg_temp.sid('a1', 4::smallint));
-- h1: alice, Crew, a custom activity "Pottery" on Thursdays. t3: a task due Thu, done at noon.
insert into public.group_activities (group_id, custom_name, created_by)
values (current_setting('test.g1')::uuid, 'Pottery', tests.get_supabase_uid('alice'));
insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, schedule_type)
select m.group_id, m.id, m.user_id, 'commitment', ga.id, 'fixed_days'
from public.memberships m
join public.group_activities ga on ga.group_id = m.group_id and ga.custom_name = 'Pottery'
where m.group_id = current_setting('test.g1')::uuid and m.user_id = tests.get_supabase_uid('alice')
  and m.ended_at is null;
select pg_catalog.set_config('test.h1', (select c.id::text from public.commitments c
  join public.group_activities ga on ga.id = c.group_activity_id where ga.custom_name = 'Pottery'), true);
insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days)
values (current_setting('test.h1')::uuid, current_setting('test.g1')::uuid, '2026-11-16', array[4]::smallint[]);
select pg_temp.add_day_sessions(current_setting('test.h1')::uuid, '2026-11-16', array[4]::smallint[]);
select pg_catalog.set_config('test.t3', pg_temp.add_task('alice', 'g1', 'groceries', 'Pharmacy', '2026-11-19', '2026-11-18 09:00+00')::text, true);
select pg_temp.check_in(pg_temp.sid('t3', 0::smallint), '2026-11-19 12:00+00');
select tests.freeze_time('2026-11-19 19:05:00+00');
select private.tick_step_6_nudges();
select ok(pg_temp.nudged(pg_temp.sid('a1', 4::smallint)), 'a pending freeze does not stop the nudge');
select is(
  (select n.params ->> 'activity_name' from public.notifications n
   where n.dedupe_key = 'nudge:' || pg_temp.sid('t1', 0::smallint)::text),
  'Grocery run', 'a task is nudged on its deadline day, with the task''s name');
select is(pg_temp.nudges('a2'), 0, 'times per week, Thu: 3 needed, 4 days left: no nudge');
select is(
  (select n.params ->> 'activity_name' from public.notifications n
   where n.dedupe_key = 'nudge:' || pg_temp.sid('h1', 4::smallint)::text),
  'Pottery', 'a habit on a custom activity is nudged with the custom name');
select ok(not pg_temp.nudged(pg_temp.sid('t3', 0::smallint)), 'a task already done on its deadline day gets no nudge');

-- ===== Fri 20 Nov =====
-- a5: one row frozen, so the target is 2; 0 done; 3 days left: no nudge (2 <> 3).
-- a9: alice, Crew, Read 3 times per week: nudged Fri on slot 1, which then gets a pending freeze,
-- so the Fri check-in fills slot 2 (post_checkin skips a row with a pending freeze).
select pg_catalog.set_config('test.a9', pg_temp.add_plan('alice', 'g1', 'read', null, 3::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a9')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 3) s;
select pg_temp.freeze(pg_temp.sid('a5', 3::smallint));
select tests.freeze_time('2026-11-20 19:05:00+00');
select private.tick_step_6_nudges();
select is(
  (select n.session_id from public.notifications n
   join public.sessions s on s.id = n.session_id
   where n.type = 'nudge' and s.commitment_id = current_setting('test.a2')::uuid),
  pg_temp.sid('a2', 1::smallint), 'times per week at risk (3 needed, 3 days left): nudged on the lowest open row');
select is(pg_temp.nudges('a5'), 0, 'a freeze-lowered target (2 needed, 3 days left): no nudge');
-- t2: a task due Fri, added Fri 19:30 (after 19:00).
select tests.freeze_time('2026-11-20 19:30:00+00');
select pg_temp.freeze_pending(pg_temp.sid('a9', 1::smallint));
select pg_temp.check_in(pg_temp.sid('a9', 2::smallint), '2026-11-20 19:30+00');
select pg_catalog.set_config('test.t2', pg_temp.add_task('alice', 'g1', 'groceries', 'Late run', '2026-11-20', '2026-11-20 19:30+00')::text, true);
select pg_temp.check_in(pg_temp.sid('a2', 1::smallint), '2026-11-20 19:30+00');
-- The check-in fills slot 1 (as post_checkin would): 2 needed, 3 days left.
select tests.freeze_time('2026-11-20 19:40:00+00');
select private.tick_step_6_nudges();
select is(pg_temp.nudges('a2'), 1, 'after that day''s check-in (2 needed, 3 days left) no second nudge');
select ok(not pg_temp.nudged(pg_temp.sid('t2', 0::smallint)), 'a task added after 19:00 gets no nudge that day');

-- ===== Sat 21 Nov =====
-- a7: alice, Crew, Walk 3 times per week, 0 done until a check-in Sat 10:00: then 2 needed, 2 days
-- left, but one counted today.
select pg_catalog.set_config('test.a7', pg_temp.add_plan('alice', 'g1', 'walk', null, 3::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a7')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 3) s;
select pg_temp.check_in(pg_temp.sid('a7', 1::smallint), '2026-11-21 10:00+00');
-- a9's freeze is denied Sat morning: slot 1 (nudged Fri) is open again and first in the order.
update public.freeze_requests set status = 'denied', closed_at = '2026-11-21 09:00+00'
where session_id = pg_temp.sid('a9', 1::smallint);
-- a8: alice, Crew, Yoga 2 times per week, slot 1 with a pending freeze: Sat 2 needed, 2 days left.
select pg_catalog.set_config('test.a8', pg_temp.add_plan('alice', 'g1', 'yoga', null, 2::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a8')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 2) s;
select pg_temp.freeze_pending(pg_temp.sid('a8', 1::smallint));
select tests.freeze_time('2026-11-21 19:05:00+00');
select private.tick_step_6_nudges();
select ok(pg_temp.nudged(pg_temp.sid('a2', 2::smallint)), 'times per week at risk again (2 needed, 2 days left): the next open row');
select ok(pg_temp.nudged(pg_temp.sid('a5', 1::smallint)), 'a freeze-lowered target at risk (2 needed, 2 days left) is nudged');
select is(pg_temp.nudges('a7'), 0, 'at risk but a check-in already counted today: no nudge');
select ok(pg_temp.nudged(pg_temp.sid('a9', 1::smallint)) and pg_temp.nudged(pg_temp.sid('a9', 3::smallint)),
  'a row nudged on an earlier day and open again neither blocks today''s nudge nor takes it (fresh row)');
select ok(pg_temp.nudged(pg_temp.sid('a8', 2::smallint)) and not pg_temp.nudged(pg_temp.sid('a8', 1::smallint)),
  'the times-per-week row is the one a check-in would fill (rows without a pending freeze first)');
-- A pending freeze on the nudged slot 2 moves slot 3 first in the order (post_checkin prefers rows
-- without one); the already nudged open slot 2 still stops a second row.
select pg_temp.freeze_pending(pg_temp.sid('a2', 2::smallint));
select tests.freeze_time('2026-11-21 19:20:00+00');
select private.tick_step_6_nudges();
select is(pg_temp.nudges('a2') || '/' || pg_temp.nudges('a5'), '2/1', 'a repeated tick adds no times-per-week row');

-- ===== Sun 22 Nov: through the tick =====
-- a2: 2 needed, 1 day left: lost, no nudge. a1 Sunday open: nudged by private.tick().
select tests.freeze_time('2026-11-22 19:05:00+00');
select private.tick();
select ok(pg_temp.nudged(pg_temp.sid('a1', 7::smallint)), 'private.tick() queues nudges (step 6)');
select is((select h.last_error_step from public.heartbeat h), null, 'and records no error');
select is(pg_temp.nudges('a2'), 2, 'times per week, Sun: 2 needed, 1 day left: no nudge');
select ok(
  exists (select 1 from public.notifications n
          where n.dedupe_key = 'nudge:' || pg_temp.sid('a1', 1::smallint)::text
            and n.session_id = pg_temp.sid('a1', 1::smallint)),
  'Monday''s nudge row stays after the day ends, with its session_id');

-- ===== DST =====
-- a6: alice, Sunday Paint in the week of Mon 23 Mar 2026; London springs forward that Sunday, so
-- 19:00 BST = 18:00 UTC.
select tests.freeze_time('2026-03-28 12:00:00+00');
select pg_catalog.set_config('test.a6', pg_temp.add_plan('alice', 'g1', 'paint', array[7]::smallint[], null, '2026-03-23')::text, true);
select pg_temp.add_day_sessions(current_setting('test.a6')::uuid, '2026-03-23', array[7]::smallint[]);
select tests.freeze_time('2026-03-29 17:55:00+00');
select private.tick_step_6_nudges();
select ok(not pg_temp.nudged(pg_temp.sid('a6', 7::smallint, '2026-03-23')), 'on the DST day, not at 18:55 BST');
select tests.freeze_time('2026-03-29 18:05:00+00');
select private.tick_step_6_nudges();
select ok(pg_temp.nudged(pg_temp.sid('a6', 7::smallint, '2026-03-23')), 'on the DST day the nudge fires at 19:00 BST (18:00 UTC)');

-- ===== Nudge switched off (Story 6.8 prefs through the real step; Epic 6 retro F4) =====
-- bob (Auckland): Paint on Mondays in week E; his Monday 19:00 NZDT = Mon 23 Nov 06:00 UTC. He
-- turns the nudge off first: the step writes no row at all.
select tests.freeze_time('2026-11-22 20:00:00+00');
select pg_catalog.set_config('test.b3', pg_temp.add_plan('bob', 'g1', 'paint', array[1]::smallint[], null, '2026-11-23')::text, true);
select pg_temp.add_day_sessions(current_setting('test.b3')::uuid, '2026-11-23', array[1]::smallint[]);
select tests.authenticate_as('bob');
select public.set_notification_pref('nudge', false);
reset role;
select tests.freeze_time('2026-11-23 06:05:00+00');
select is(private.tick_step_6_nudges(), null, 'nudge off: the step runs clean');
select ok(
  not pg_temp.nudged(pg_temp.sid('b3', 1::smallint, '2026-11-23'))
  and not exists (select 1 from public.notifications n
                  where n.user_id = tests.get_supabase_uid('bob') and n.created_at >= '2026-11-22 20:00:00+00'),
  'nudge off: an open session due at 19:00 gets no row at all');

-- ===== Error paths =====
-- Week E (Mon 23 Nov). alice: e1 Paint and e2 Run on Mondays, e3 Walk on Tuesdays. queue_notification
-- is replaced (same function, rolled back with the test) so it raises for one activity.
select tests.freeze_time('2026-11-23 06:00:00+00');
select pg_catalog.set_config('test.e1', pg_temp.add_plan('alice', 'g1', 'paint', array[1]::smallint[], null, '2026-11-23')::text, true);
select pg_temp.add_day_sessions(current_setting('test.e1')::uuid, '2026-11-23', array[1]::smallint[]);
select pg_catalog.set_config('test.e2', pg_temp.add_plan('alice', 'g1', 'run', array[1]::smallint[], null, '2026-11-23')::text, true);
select pg_temp.add_day_sessions(current_setting('test.e2')::uuid, '2026-11-23', array[1]::smallint[]);
select pg_catalog.set_config('test.e3', pg_temp.add_plan('alice', 'g1', 'walk', array[2]::smallint[], null, '2026-11-23')::text, true);
select pg_temp.add_day_sessions(current_setting('test.e3')::uuid, '2026-11-23', array[2]::smallint[]);
create or replace function private.queue_notification(
  p_user_id uuid, p_group_id uuid, p_type text, p_target_kind text, p_target_id uuid, p_week_start date,
  p_session_id uuid, p_reminder_id uuid, p_params jsonb, p_dedupe_key text)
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
  if p_params ->> 'activity_name' = current_setting('test.fail_activity') then
    raise exception 'boom';
  end if;
  return v_id;
end;
$$;
-- The failing row is the one processed first (rows run in commitment order), so the passing one
-- shows the loop carries on after a failure; it raises after its insert, so the row's block must
-- roll the write back.
select pg_catalog.set_config('test.fail_activity',
  case when current_setting('test.e1')::uuid < current_setting('test.e2')::uuid then 'Paint' else 'Run' end, true);
select tests.freeze_time('2026-11-23 19:05:00+00');
select ok(private.tick_step_6_nudges() like 'nudge %: boom', 'a failing row makes the step return its error');
select ok(
  case current_setting('test.fail_activity')
    when 'Paint' then not pg_temp.nudged(pg_temp.sid('e1', 1::smallint, '2026-11-23'))
    else not pg_temp.nudged(pg_temp.sid('e2', 1::smallint, '2026-11-23')) end,
  'the failing row''s write is rolled back');
select ok(
  case current_setting('test.fail_activity')
    when 'Paint' then pg_temp.nudged(pg_temp.sid('e2', 1::smallint, '2026-11-23'))
    else pg_temp.nudged(pg_temp.sid('e1', 1::smallint, '2026-11-23')) end,
  'a row after the failing one still gets its nudge');

-- Tue 24 Nov 19:05: the reminders part raises; the tick still runs the nudge and records step 6.
create or replace function private.tick_step_6_reminders()
returns text
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'reminders down';
end;
$$;
select tests.freeze_time('2026-11-24 19:05:00+00');
select private.tick();
select ok(pg_temp.nudged(pg_temp.sid('e3', 2::smallint, '2026-11-23')), 'a failing reminders part does not stop the nudge');
select is((select h.last_error_step::integer || ':' || h.last_error from public.heartbeat h), '6:reminders down',
  'the tick records the failure as step 6');

select * from finish();
rollback;
