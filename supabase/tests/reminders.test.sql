-- Reminders (Story 6.4): table shape, RLS, grants (AD-16), set_reminders (replace keeps ids, dedupe,
-- minute cut, cap of 10, not owner, left, ended), get_my_reminders, and tick step 6: each schedule
-- type's fire rule, done and frozen sessions, the 1 h stale drop, catch-up after a paused tick, a
-- reminder added after its time, a DST-change day, a member in a non-UTC zone, left / ended / not
-- started / locked, a waiting group, and the tick running step 6.
--
-- Cast: alice (Europe/London) creates "Crew" (London) and "Solo" (London, waiting); bob
-- (Pacific/Auckland) and dave (Europe/London) join Crew. Commitments, versions and sessions are
-- written directly (as the table owner), sessions in the member's zone; check-ins and freezes too.
-- Reminders go through set_reminders (or directly where set_reminders refuses). The clock is frozen
-- with tests.freeze_time; the routines that read it get their search_path pointed at test_overrides.
-- November 2026: GMT in London (UTC+0), NZDT in Auckland (UTC+13); week D = Mon 16 Nov. March 2026:
-- London springs forward on Sun 29 Mar (GMT -> BST).
begin;
select plan(74);

select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');
select tests.create_supabase_user('dave');

-- ===== Shape =====
select has_table('public', 'reminders', 'table public.reminders exists');
select columns_are('public', 'reminders',
  array['id', 'group_id', 'membership_id', 'commitment_id', 'local_time', 'created_at', 'updated_at'],
  'reminders has the story''s columns');
select col_type_is('public', 'reminders', 'local_time', 'time without time zone', 'local_time is a time');
select is(
  (select pg_catalog.array_agg(a.attname::text || ':' || c.confdeltype::text order by a.attname::text collate "C")
   from pg_catalog.pg_constraint c
   join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.conrelid = 'public.reminders'::regclass and c.contype = 'f'),
  array['commitment_id:c', 'group_id:c', 'membership_id:c'],
  'group, membership and commitment cascade on delete'
);
select ok(
  exists (select 1 from pg_catalog.pg_constraint c
          where c.conrelid = 'public.reminders'::regclass and c.contype = 'u'
            and c.conname = 'reminders_commitment_time_key'),
  'unique (commitment_id, local_time)'
);
select fk_ok('public', 'notifications', 'reminder_id', 'public', 'reminders', 'id',
  'notifications.reminder_id references reminders');
select has_index('public', 'notifications', 'notifications_reminder_id_idx', array['reminder_id'],
  'index on notifications.reminder_id');
select has_trigger('public', 'reminders', 'reminders_set_updated_at', 'reminders has the updated_at trigger');
select tests.rls_enabled('public', 'reminders');
select policies_are('public', 'reminders', array['reminders_select_own'],
  'reminders has exactly the one owner select policy');
select ok(
  (select bool_and('search_path=""' = any (p.proconfig)) from pg_catalog.pg_proc p
   where p.oid in ('public.set_reminders(uuid, time[])'::regprocedure,
                   'public.get_my_reminders()'::regprocedure,
                   'private.tick_step_6_reminders()'::regprocedure,
                   'private.tick()'::regprocedure)),
  'the new functions and the tick pin search_path to empty'
);
select ok(
  (select pg_catalog.strpos(p.prosrc, 'private.lock_due_weeks()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_6_reminders()')
          and pg_catalog.strpos(p.prosrc, 'private.tick_step_6_reminders()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_7_retention()')
   from pg_catalog.pg_proc p where p.oid = 'private.tick()'::regprocedure),
  'tick calls step 6 after the step 5 slot and before step 7'
);

-- ===== Grants per role =====
select ok(has_table_privilege('authenticated', 'public.reminders', 'SELECT'), 'authenticated: SELECT on reminders');
select ok(
  not has_table_privilege('authenticated', 'public.reminders', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('authenticated', 'public.reminders', 'INSERT, UPDATE, REFERENCES'),
  'authenticated: no write privilege on reminders'
);
select ok(
  not has_table_privilege('anon', 'public.reminders', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
  'anon: no privileges on reminders'
);
select ok(
  has_function_privilege('authenticated', 'public.set_reminders(uuid, time[])', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.get_my_reminders()', 'EXECUTE'),
  'authenticated can execute set_reminders and get_my_reminders'
);
select ok(
  not has_function_privilege('anon', 'public.set_reminders(uuid, time[])', 'EXECUTE')
  and not has_function_privilege('public', 'public.set_reminders(uuid, time[])', 'EXECUTE')
  and not has_function_privilege('anon', 'public.get_my_reminders()', 'EXECUTE')
  and not has_function_privilege('public', 'public.get_my_reminders()', 'EXECUTE'),
  'anon and PUBLIC cannot execute set_reminders or get_my_reminders'
);
select ok(
  not has_function_privilege('authenticated', 'private.tick_step_6_reminders()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.tick_step_6_reminders()', 'EXECUTE')
  and not has_function_privilege('public', 'private.tick_step_6_reminders()', 'EXECUTE'),
  'no client role can execute private.tick_step_6_reminders'
);
select ok(
  (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'public.set_reminders(uuid, time[])'::regprocedure)
  and not (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'public.get_my_reminders()'::regprocedure),
  'set_reminders is security definer; get_my_reminders is security invoker'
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
alter function public.set_reminders(uuid, time[]) set search_path = test_overrides, pg_catalog;
alter function public.get_my_reminders() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_6_reminders() set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;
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

-- The reminder id of a commitment's time.
create function pg_temp.rid(p_commitment text, p_time time)
returns uuid
language sql
as $$
  select r.id from public.reminders r
  where r.commitment_id = current_setting('test.' || p_commitment)::uuid and r.local_time = p_time;
$$;

-- Whether a reminder row was queued for a commitment's time on a member-local day.
create function pg_temp.fired(p_commitment text, p_time time, p_day date)
returns boolean
language sql
as $$
  select exists (
    select 1 from public.notifications n
    where n.dedupe_key = 'reminder:' || pg_temp.rid(p_commitment, p_time)::text || ':' || p_day::text
  );
$$;

-- A commitment's reminder times as "07:00,21:00".
create function pg_temp.times(p_commitment text)
returns text
language sql
as $$
  select coalesce(string_agg(to_char(r.local_time, 'HH24:MI'), ',' order by r.local_time), '-')
  from public.reminders r
  where r.commitment_id = current_setting('test.' || p_commitment)::uuid;
$$;

-- ===== set_reminders =====
-- Mon 16 Nov 06:00 UTC. a1: alice, Gym, Mon Wed Fri.
select tests.freeze_time('2026-11-16 06:00:00+00');
select pg_catalog.set_config('test.a1', pg_temp.add_plan('alice', 'g1', 'gym', array[1, 3, 5]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.a1')::uuid, '2026-11-16', array[1, 3, 5]::smallint[]);
select pg_catalog.set_config('test.a1_mon', (select s.id::text from public.sessions s
  where s.commitment_id = current_setting('test.a1')::uuid and s.slot = 1), true);
select pg_catalog.set_config('test.a1_wed', (select s.id::text from public.sessions s
  where s.commitment_id = current_setting('test.a1')::uuid and s.slot = 3), true);
select pg_catalog.set_config('test.a1_fri', (select s.id::text from public.sessions s
  where s.commitment_id = current_setting('test.a1')::uuid and s.slot = 5), true);

select tests.authenticate_as('alice');
select lives_ok(
  format($$ select public.set_reminders(%L, array['18:30', '07:00', '07:00', null]::time[]) $$, current_setting('test.a1')),
  'set_reminders saves the owner''s times');
reset role;
select is(pg_temp.times('a1'), '07:00,18:30', 'duplicates and nulls are dropped');
select pg_catalog.set_config('test.r0700', pg_temp.rid('a1', '07:00')::text, true);
select tests.authenticate_as('alice');
select public.set_reminders(current_setting('test.a1')::uuid, array['07:00:59', '12:00']::time[]);
reset role;
select is(pg_temp.times('a1'), '07:00,12:00', 'a second call replaces the times, cut to the minute');
select is(pg_temp.rid('a1', '07:00')::text, current_setting('test.r0700'),
  'a time that stays keeps its row (and id)');
select is((select r.created_at from public.reminders r where r.id = pg_temp.rid('a1', '12:00')),
  '2026-11-16 06:00:00+00'::timestamptz, 'a new row is stamped with now()');

select tests.authenticate_as('alice');
select throws_ok(
  format($$ select public.set_reminders(%L, array['01:00','02:00','03:00','04:00','05:00','06:00','07:00','08:00','09:00','10:00','11:00']::time[]) $$,
    current_setting('test.a1')),
  'P0001', 'rate_limited', 'more than 10 times raise rate_limited');
select lives_ok(
  format($$ select public.set_reminders(%L, array['01:00','02:00','03:00','04:00','05:00','06:00','07:00','08:00','09:00','10:00','10:00:30']::time[]) $$,
    current_setting('test.a1')),
  '11 entries that cut to 10 distinct times are fine');
select public.set_reminders(current_setting('test.a1')::uuid, array['07:00', '12:00']::time[]);
select throws_ok(
  $$ select public.set_reminders(gen_random_uuid(), array['07:00']::time[]) $$,
  'P0001', 'not_member', 'an unknown id raises not_member');
select tests.authenticate_as('bob');
select throws_ok(
  format($$ select public.set_reminders(%L, array['07:00']::time[]) $$, current_setting('test.a1')),
  'P0001', 'not_member', 'someone else''s habit raises not_member');
select throws_ok(
  format($$ insert into public.reminders (group_id, membership_id, commitment_id, local_time)
            select group_id, membership_id, id, '09:00' from public.commitments where id = %L $$, current_setting('test.a1')),
  '42501', null, 'clients cannot insert reminders');
select is((select count(*)::integer from public.reminders), 0, 'bob reads none of alice''s reminders');
select tests.authenticate_as('alice');
select is((select count(*)::integer from public.reminders), 2, 'alice reads her own reminders');
reset role;
select is(pg_temp.times('a1'), '07:00,12:00', 'the refused calls changed nothing');

-- Ended: a habit that ended last week, a task whose session ended.
select pg_catalog.set_config('test.a5', pg_temp.add_plan('alice', 'g1', 'walk', array[1]::smallint[], null, '2026-11-02', '2026-11-09')::text, true);
select pg_catalog.set_config('test.t0', pg_temp.add_task('alice', 'g1', 'groceries', 'Old run', '2026-11-15', '2026-11-14 09:00+00')::text, true);
select tests.authenticate_as('alice');
select throws_ok(
  format($$ select public.set_reminders(%L, array['07:00']::time[]) $$, current_setting('test.a5')),
  'P0001', 'commitment_ended', 'an ended habit raises commitment_ended');
select throws_ok(
  format($$ select public.set_reminders(%L, array['07:00']::time[]) $$, current_setting('test.t0')),
  'P0001', 'commitment_ended', 'a task whose session ended raises commitment_ended');
reset role;
-- Written directly for the fire rules below (an ended habit and one that starts next week).
insert into public.reminders (group_id, membership_id, commitment_id, local_time, created_at)
select c.group_id, c.membership_id, c.id, '07:00', '2026-11-01 00:00+00'
from public.commitments c where c.id = current_setting('test.a5')::uuid;
select pg_catalog.set_config('test.a6', pg_temp.add_plan('alice', 'g1', 'yoga', array[1]::smallint[], null, '2026-11-23')::text, true);
select tests.authenticate_as('alice');
select lives_ok(
  format($$ select public.set_reminders(%L, array['07:00']::time[]) $$, current_setting('test.a6')),
  'a habit that starts next week takes reminders');

-- dave: Monday walk, 07:00, then leaves the group.
reset role;
select pg_catalog.set_config('test.d1', pg_temp.add_plan('dave', 'g1', 'walk', array[1]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.d1')::uuid, '2026-11-16', array[1]::smallint[]);
select pg_catalog.set_config('test.d2', pg_temp.add_task('dave', 'g1', 'groceries', 'Dave run', '2026-11-20', '2026-11-16 05:00+00')::text, true);
select tests.authenticate_as('dave');
select public.set_reminders(current_setting('test.d1')::uuid, array['07:00']::time[]);
select public.set_reminders(current_setting('test.d2')::uuid, array['09:00']::time[]);
select public.leave_group(current_setting('test.g1')::uuid);
select throws_ok(
  format($$ select public.set_reminders(%L, array['08:00']::time[]) $$, current_setting('test.d1')),
  'P0001', 'not_member', 'after leaving, set_reminders raises not_member');
select is((select count(*)::integer from public.get_my_reminders()), 0,
  'after leaving, get_my_reminders lists nothing of that group (not even an open task)');

-- a2: alice, Study, 3 times per week, 20:00. a3: Run, every day, 08:30 added at 09:00.
reset role;
select pg_catalog.set_config('test.a2', pg_temp.add_plan('alice', 'g1', 'study', null, 3::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a2')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 3) s;
select pg_catalog.set_config('test.a3', pg_temp.add_plan('alice', 'g1', 'run', array[1, 2, 3, 4, 5, 6, 7]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.a3')::uuid, '2026-11-16', array[1, 2, 3, 4, 5, 6, 7]::smallint[]);
-- a7: alice, Meditate, 7 times per week, 23:50 (the catch-up just after midnight).
select pg_catalog.set_config('test.a7', pg_temp.add_plan('alice', 'g1', 'meditate', null, 7::smallint, '2026-11-16')::text, true);
select pg_temp.add_session(current_setting('test.a7')::uuid, '2026-11-16', s::smallint, '2026-11-16', '2026-11-22')
from generate_series(1, 7) s;
-- s1: alice in Solo (waiting group), Read every day, 10:00.
select pg_catalog.set_config('test.s1', pg_temp.add_plan('alice', 'g2', 'read', array[1, 2, 3, 4, 5, 6, 7]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.s1')::uuid, '2026-11-16', array[1, 2, 3, 4, 5, 6, 7]::smallint[]);
-- b1: bob (Auckland), Yoga on Tuesdays, 07:00 Auckland.
select pg_catalog.set_config('test.b1', pg_temp.add_plan('bob', 'g1', 'yoga', array[2]::smallint[], null, '2026-11-16')::text, true);
select pg_temp.add_day_sessions(current_setting('test.b1')::uuid, '2026-11-16', array[2]::smallint[]);
select tests.authenticate_as('alice');
select public.set_reminders(current_setting('test.a2')::uuid, array['20:00']::time[]);
select public.set_reminders(current_setting('test.a7')::uuid, array['23:50']::time[]);
select public.set_reminders(current_setting('test.s1')::uuid, array['10:00']::time[]);
select tests.authenticate_as('bob');
select public.set_reminders(current_setting('test.b1')::uuid, array['07:00']::time[]);
reset role;

-- ===== Step 6: fixed days =====
-- Mon 16 Nov 07:05 London (GMT): a1's 07:00 fires once, with Monday's session.
select tests.freeze_time('2026-11-16 07:05:00+00');
select is(private.tick_step_6_reminders(), null, 'step 6 runs without error');
select ok(pg_temp.fired('a1', '07:00', '2026-11-16'), 'a fixed-days reminder fires on its day');
select is(
  (select row(n.user_id = tests.get_supabase_uid('alice'), n.type, n.session_id::text = current_setting('test.a1_mon'),
              n.params, n.push_status, n.target_kind)::text
   from public.notifications n where n.reminder_id = pg_temp.rid('a1', '07:00')),
  '(t,reminder,t,"{""group_name"": ""Crew"", ""activity_name"": ""Gym""}",pending,)',
  'one pending reminder row for alice with the day''s session and group and activity names');
select ok(not exists (select 1 from public.notifications n where n.user_id = tests.get_supabase_uid('dave')),
  'a member who left gets nothing');
select ok(not exists (select 1 from public.notifications n
  where n.reminder_id in (select r.id from public.reminders r
                          where r.commitment_id in (current_setting('test.a5')::uuid, current_setting('test.a6')::uuid))),
  'an ended habit and one that starts next week fire nothing');
select tests.freeze_time('2026-11-16 07:10:00+00');
select private.tick_step_6_reminders();
select is((select count(*)::integer from public.notifications n where n.reminder_id = pg_temp.rid('a1', '07:00')), 1,
  'a later run queues no second row (dedupe)');

-- Mon 13:01: the 12:00 fire is 61 min stale (the tick was paused): dropped.
select tests.freeze_time('2026-11-16 13:01:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a1', '12:00', '2026-11-16'), 'a fire time more than 1 h stale is dropped');

-- Tue: no Gym session.
select tests.freeze_time('2026-11-17 07:05:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a1', '07:00', '2026-11-17'), 'fixed days fire only on scheduled days');

-- Wed: done before 07:00. Fri: frozen.
select pg_temp.check_in(current_setting('test.a1_wed')::uuid, '2026-11-18 06:30+00');
select tests.freeze_time('2026-11-18 07:05:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a1', '07:00', '2026-11-18'), 'a done session gets no reminder');
select pg_temp.freeze(current_setting('test.a1_fri')::uuid);
select tests.freeze_time('2026-11-20 07:05:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a1', '07:00', '2026-11-20'), 'a frozen session gets no reminder');

-- ===== Step 6: a reminder added after its time =====
select tests.freeze_time('2026-11-16 09:00:00+00');
select tests.authenticate_as('alice');
select public.set_reminders(current_setting('test.a3')::uuid, array['08:30']::time[]);
reset role;
select tests.freeze_time('2026-11-16 09:10:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a3', '08:30', '2026-11-16'), 'a reminder added after its time does not fire that day');
select tests.freeze_time('2026-11-17 08:35:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('a3', '08:30', '2026-11-17'), 'it fires from the next day');

-- ===== Step 6: times per week =====
-- Mon 20:40: the tick was paused since 19:59; the 20:00 fire is caught up once.
select tests.freeze_time('2026-11-16 20:40:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('a2', '20:00', '2026-11-16'), 'catch-up after a paused tick queues the row');
select is((select n.session_id from public.notifications n where n.reminder_id = pg_temp.rid('a2', '20:00')), null,
  'a times-per-week row carries no session_id');
select tests.freeze_time('2026-11-16 20:50:00+00');
select private.tick_step_6_reminders();
select is((select count(*)::integer from public.notifications n where n.reminder_id = pg_temp.rid('a2', '20:00')), 1,
  'and only once');
-- Tue: 1 of 3 counted (checked in that morning): no reminder on a day already checked in (Epic 6
-- retro Q10; the daily firing below the target is covered by Monday above).
select pg_temp.check_in((select s.id from public.sessions s where s.commitment_id = current_setting('test.a2')::uuid and s.slot = 1),
  '2026-11-17 08:00+00');
select tests.freeze_time('2026-11-17 20:01:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a2', '20:00', '2026-11-17'), 'times per week skips a day already checked in');
-- Wed: 2 counted and the third row frozen: the target (2) is met.
select pg_temp.check_in((select s.id from public.sessions s where s.commitment_id = current_setting('test.a2')::uuid and s.slot = 2),
  '2026-11-18 08:00+00');
select pg_temp.freeze((select s.id from public.sessions s where s.commitment_id = current_setting('test.a2')::uuid and s.slot = 3));
select tests.freeze_time('2026-11-18 20:01:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a2', '20:00', '2026-11-18'), 'times per week stops once the (freeze-lowered) target is met');

-- ===== Step 6: tasks =====
-- Added Tue 17 Nov 10:00, due Thu 19 Nov; reminders 09:00 and 18:00.
select tests.freeze_time('2026-11-17 10:00:00+00');
select pg_catalog.set_config('test.t1', pg_temp.add_task('alice', 'g1', 'groceries', 'Grocery run', '2026-11-19', '2026-11-17 10:00+00')::text, true);
select tests.authenticate_as('alice');
select public.set_reminders(current_setting('test.t1')::uuid, array['09:00', '18:00']::time[]);
reset role;
select tests.freeze_time('2026-11-17 10:30:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('t1', '09:00', '2026-11-17'), 'a task''s fire time before it was added does not fire');
select tests.freeze_time('2026-11-17 18:05:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('t1', '18:00', '2026-11-17'), 'a task fires on the day it was added');
select is(
  (select (n.session_id = s.id)::text || '|' || (n.params ->> 'activity_name')
   from public.notifications n
   join public.sessions s on s.commitment_id = current_setting('test.t1')::uuid
   where n.reminder_id = pg_temp.rid('t1', '18:00')),
  'true|Grocery run', 'with its session and the task''s name');
select tests.freeze_time('2026-11-18 09:05:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('t1', '09:00', '2026-11-18'), 'a task fires daily until its deadline');
select tests.freeze_time('2026-11-19 12:00:00+00');
select tests.authenticate_as('alice');
select is(
  (select string_agg(r.group_name || ':' || r.kind || ':' || r.title || ':' || r.local_time, ', ')
   from public.get_my_reminders() r),
  'Crew:task:Grocery run:09:00, Crew:task:Grocery run:18:00, Crew:commitment:Gym:07:00, Crew:commitment:Gym:12:00, Crew:commitment:Meditate:23:50, Crew:commitment:Run:08:30, Crew:commitment:Study:20:00, Crew:commitment:Yoga:07:00, Solo:commitment:Read:10:00',
  'get_my_reminders lists active habits and open tasks by group, title and time (not the ended one)');
reset role;
select pg_temp.check_in((select s.id from public.sessions s where s.commitment_id = current_setting('test.t1')::uuid),
  '2026-11-19 17:30+00');
select tests.freeze_time('2026-11-19 18:05:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('t1', '18:00', '2026-11-19'), 'a done task gets no reminder');
select tests.freeze_time('2026-11-20 12:00:00+00');
select tests.authenticate_as('alice');
select ok(not exists (select 1 from public.get_my_reminders() r where r.commitment_id = current_setting('test.t1')::uuid),
  'a task whose session ended leaves get_my_reminders');
reset role;

-- ===== Step 6: catch-up just after midnight =====
-- Thu 19 Nov 00:20: the tick was paused since Wed 23:49; Wednesday's 23:50 is caught up (yesterday).
select tests.freeze_time('2026-11-19 00:20:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('a7', '23:50', '2026-11-18'), 'a catch-up just after midnight queues yesterday''s reminder');

-- ===== get_my_reminders: another member, signed out =====
select tests.authenticate_as('bob');
select is(
  (select string_agg(r.group_name || ':' || r.title || ':' || r.local_time, ', ') from public.get_my_reminders() r),
  'Crew:Yoga:07:00', 'get_my_reminders lists only the caller''s own reminders');
select tests.clear_authentication();
select throws_ok($$ select * from public.get_my_reminders() $$, '42501', null,
  'signed out (anon), get_my_reminders is refused');
reset role;

-- ===== Step 6: a member in a non-UTC zone =====
-- bob's Tuesday 07:00 in Auckland (NZDT, UTC+13) = Mon 16 Nov 18:00 UTC.
select tests.freeze_time('2026-11-16 17:55:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('b1', '07:00', '2026-11-17'), 'not before the member''s local time');
select tests.freeze_time('2026-11-16 18:05:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('b1', '07:00', '2026-11-17'), 'a non-UTC member''s reminder fires at their local time, keyed by their local date');

-- ===== Step 6: a waiting group, then a locked week =====
select tests.freeze_time('2026-11-16 10:05:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('s1', '10:00', '2026-11-16'), 'a waiting group fires as usual');
insert into public.group_weeks (group_id, week_start, lock_at)
values (current_setting('test.g2')::uuid, '2026-11-16', '2026-11-17 00:00+00')
on conflict (group_id, week_start) do update set lock_at = excluded.lock_at;
select tests.freeze_time('2026-11-18 10:05:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('s1', '10:00', '2026-11-18'), 'a locked week fires nothing');

-- ===== Step 6: DST =====
-- a4: alice, Sunday 7:00 in the week of Mon 23 Mar 2026; London springs forward that Sunday, so
-- 07:00 BST = 06:00 UTC.
select tests.freeze_time('2026-03-28 12:00:00+00');
select pg_catalog.set_config('test.a4', pg_temp.add_plan('alice', 'g1', 'paint', array[7]::smallint[], null, '2026-03-23')::text, true);
select pg_temp.add_day_sessions(current_setting('test.a4')::uuid, '2026-03-23', array[7]::smallint[]);
select tests.authenticate_as('alice');
select public.set_reminders(current_setting('test.a4')::uuid, array['07:00']::time[]);
reset role;
select tests.freeze_time('2026-03-29 05:55:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('a4', '07:00', '2026-03-29'), 'on the DST day, not at 06:55 BST');
select tests.freeze_time('2026-03-29 06:05:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('a4', '07:00', '2026-03-29'), 'on the DST day it fires at 07:00 BST (06:00 UTC)');

-- ===== The tick runs step 6 =====
-- Sat 21 Nov 08:35: a3's 08:30, through private.tick().
select tests.freeze_time('2026-11-21 08:35:00+00');
select private.tick();
select ok(pg_temp.fired('a3', '08:30', '2026-11-21'), 'private.tick() queues reminders (step 6)');
select is((select h.last_error_step from public.heartbeat h), null, 'and records no error');

-- Removing a reminder keeps its notification row (reminder_id set null).
select tests.authenticate_as('alice');
select public.set_reminders(current_setting('test.a3')::uuid, '{}'::time[]);
reset role;
select is(pg_temp.times('a3'), '-', 'an empty list removes every reminder');
select is(
  (select count(*)::integer from public.notifications n
   where n.type = 'reminder' and n.reminder_id is null and n.user_id = tests.get_supabase_uid('alice')),
  3, 'the removed reminder''s rows (Tue, Wed, Sat) stay, with reminder_id set null');

select * from finish();
rollback;
