-- Epic 6 retro fixes (F2, Q10, D4; spec-epic-6-retro-fixes.md): an admin overturn sends the owner
-- one vote_results row ("counts now", plus the freeze line when it cancelled an approved freeze),
-- marks the challenge's earlier result rows (owner, challenger) and the cancelled freeze's result
-- row overturned in place (read state and push status kept), gives the challenger no new row, and
-- follows the owner's "Vote results" pref; a times-per-week reminder skips a member-local day with a
-- counted check-in and fires the next day; tick step 1 reads the lock time through week_lock_at
-- (a locked week still gets no sessions and still moves the marker).
--
-- Cast (every zone UTC; memberships back-dated to 1 Oct): "Trio": alice (admin), bob, carol. bob
-- has Gym Mon Wed Fri and Walk 3 times per week (reminder 20:00) from Mon 16 Nov 2026, and Run
-- once a week from Mon 2 Nov. Week Mon 16 to Sun 22 Nov locks Thu 26 Nov 00:00. Check-ins are
-- written directly as the table owner; carol questions them and nobody votes (a lone challenger:
-- doesn't count). The routines that read the clock get their search_path pointed at test_overrides.
begin;
set local timezone = 'UTC';
select plan(21);

select tests.create_supabase_user(u) from pg_catalog.unnest(array['alice', 'bob', 'carol', 'dave']) u;

-- ===== Shape =====
select ok(
  (select pg_catalog.strpos(p.prosrc, 'private.week_lock_at(v_c.group_id, v_week)') > 0
          and pg_catalog.strpos(p.prosrc, 'v_lock_at') = 0
   from pg_catalog.pg_proc p where p.oid = 'private.tick_step_1_sessions()'::regprocedure),
  'tick step 1 reads the lock time through week_lock_at (no inline copy)'
);
select ok(
  (select bool_and('search_path=""' = any (p.proconfig)) from pg_catalog.pg_proc p
   where p.oid in ('public.overturn_ruling(uuid)'::regprocedure,
                   'private.tick_step_6_reminders()'::regprocedure,
                   'private.tick_step_1_sessions()'::regprocedure))
  and (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'public.overturn_ruling(uuid)'::regprocedure)
  and has_function_privilege('authenticated', 'public.overturn_ruling(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.overturn_ruling(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.tick_step_6_reminders()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.tick_step_1_sessions()', 'EXECUTE'),
  'empty search_path; overturn_ruling security definer for authenticated only; the tick steps not client-executable'
);

-- ===== Profiles and group =====
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'UTC');
select tests.authenticate_as('dave');
select public.save_profile('Dave', 'Pacific/Auckland');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.g', public.create_group('Trio')::text, true);
select pg_catalog.set_config('test.code', (select code from public.create_invite(current_setting('test.g')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('carol');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('dave');
select public.join_group(current_setting('test.code'));

reset role;
update public.memberships set joined_at = '2026-10-01 00:00:00+00';

alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function public.create_challenge(uuid) set search_path = test_overrides, pg_catalog;
alter function public.cast_vote(text, uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.close_vote(uuid) set search_path = test_overrides, pg_catalog;
alter function public.overturn_ruling(uuid) set search_path = test_overrides, pg_catalog;
alter function public.request_freeze(uuid, text, uuid, date) set search_path = test_overrides, pg_catalog;
alter function public.set_reminders(uuid, time[]) set search_path = test_overrides, pg_catalog;
alter function private.tick_step_1_sessions() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_6_reminders() set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;
alter function private.checkin_challenge_until(uuid, timestamptz) set search_path = test_overrides, pg_catalog;
alter function private.badge_criteria_met(uuid, date) set search_path = test_overrides, pg_catalog;
alter function private.current_streak(uuid) set search_path = test_overrides, pg_catalog;

select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));

-- A commitment with one version from p_from (fixed days when p_days is set, else times per week
-- with p_target), written directly.
create function pg_temp.add_plan(p_user text, p_preset text, p_days smallint[], p_target smallint, p_from date)
returns uuid
language plpgsql
as $$
declare
  v_uid uuid := tests.get_supabase_uid(p_user);
  v_group uuid := current_setting('test.g')::uuid;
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
  insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, schedule_type)
  values (v_group, v_membership, v_uid, 'commitment', v_activity,
          case when p_days is null then 'times_per_week' else 'fixed_days' end)
  returning id into v_id;
  insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days, target)
  values (v_id, v_group, p_from, p_days, p_target);
  return v_id;
end;
$$;

-- The session id of a commitment (setting name) this week, by slot.
create function pg_temp.sid(p_commitment text, p_slot integer)
returns uuid
language sql
security definer
as $$
  select s.id from public.sessions s
  where s.commitment_id = current_setting('test.' || p_commitment)::uuid
    and s.week_start = '2026-11-16' and s.slot = p_slot;
$$;

-- A check-in (setting name p_id) written directly on a session, taken and received at p_at.
create function pg_temp.checkin(p_id text, p_commitment text, p_slot integer, p_at timestamptz)
returns void
language plpgsql
as $$
begin
  perform pg_catalog.set_config('test.' || p_id, pg_catalog.gen_random_uuid()::text, true);
  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
  select current_setting('test.' || p_id)::uuid, c.group_id, c.user_id, c.id,
         pg_temp.sid(p_commitment, p_slot), p_at, p_at, p_at, false
  from public.commitments c
  where c.id = current_setting('test.' || p_commitment)::uuid;
end;
$$;

-- carol questions a check-in (setting name) at p_at and the vote closes at once with no ballots
-- (doesn't count); the challenge id is stored as ch_<checkin>.
create function pg_temp.ruled_out(p_checkin text, p_at timestamptz)
returns void
language plpgsql
as $$
begin
  perform tests.freeze_time(p_at);
  perform tests.authenticate_as('carol');
  perform public.create_challenge(current_setting('test.' || p_checkin)::uuid);
  reset role;
  perform pg_catalog.set_config('test.ch_' || p_checkin, (select ch.id::text from public.challenges ch
    where ch.checkin_id = current_setting('test.' || p_checkin)::uuid), true);
  perform private.close_vote(current_setting('test.ch_' || p_checkin)::uuid);
end;
$$;

-- alice overturns the ruling on a check-in (setting name) at p_at.
create function pg_temp.overturn(p_checkin text, p_at timestamptz)
returns void
language plpgsql
as $$
begin
  perform tests.freeze_time(p_at);
  perform tests.authenticate_as('alice');
  perform public.overturn_ruling(current_setting('test.ch_' || p_checkin)::uuid);
  reset role;
end;
$$;

-- A notification by dedupe key: name|outcome|overturn|freeze_cancelled|overturned|read|push_wanted|push_status.
create function pg_temp.note(p_key text)
returns text
language sql
as $$
  select p.display_name || '|' || coalesce(n.params ->> 'outcome', '-')
    || '|' || coalesce(n.params ->> 'overturn', '-') || '|' || coalesce(n.params ->> 'freeze_cancelled', '-')
    || '|' || coalesce(n.params ->> 'overturned', '-') || '|' || (n.read_at is not null)::text
    || '|' || n.push_wanted::text || '|' || coalesce(n.push_status, '-')
  from public.notifications n
  join public.profiles p on p.id = n.user_id
  where n.dedupe_key = p_key;
$$;

-- The result dedupe key of a challenge or freeze (setting name) for a user.
create function pg_temp.rkey(p_setting text, p_user text)
returns text
language sql
as $$
  select 'result:' || current_setting('test.' || p_setting) || ':' || tests.get_supabase_uid(p_user)::text;
$$;

-- The overturn dedupe key of a check-in's challenge (bob is always the owner).
create function pg_temp.okey(p_checkin text)
returns text
language sql
as $$
  select 'overturn:' || current_setting('test.ch_' || p_checkin) || ':' || tests.get_supabase_uid('bob')::text;
$$;

-- Whether a habit's (setting name, default bob's Walk) 20:00 reminder fired on a member-local day.
create function pg_temp.fired(p_day date, p_commitment text default 'walk')
returns boolean
language sql
as $$
  select exists (
    select 1 from public.notifications n
    join public.reminders r on r.id = n.reminder_id
    where r.commitment_id = current_setting('test.' || p_commitment)::uuid
      and n.dedupe_key = 'reminder:' || r.id::text || ':' || p_day::text
  );
$$;

grant execute on function pg_temp.sid(text, integer) to authenticated;

select pg_catalog.set_config('test.gym', pg_temp.add_plan('bob', 'gym', array[1, 3, 5]::smallint[], null, '2026-11-16')::text, true);
select pg_catalog.set_config('test.walk', pg_temp.add_plan('bob', 'walk', null, 3::smallint, '2026-11-16')::text, true);
select pg_catalog.set_config('test.run', pg_temp.add_plan('bob', 'run', null, 1::smallint, '2026-11-02')::text, true);
select pg_catalog.set_config('test.dwalk', pg_temp.add_plan('dave', 'walk', null, 3::smallint, '2026-11-16')::text, true);

-- ===== Tick step 1 (week_lock_at) =====
-- Mon 16 Nov 00:30: Run's week of 2 Nov locked on Thu 12 Nov (no sessions, marker moves on); the
-- week of 9 Nov locks Thu 19 Nov (sessions); this week gets sessions for every habit.
select tests.freeze_time('2026-11-16 00:30:00+00');
select is(private.tick_step_1_sessions(), null, 'tick step 1 runs clean');
select is(
  (select pg_catalog.string_agg(x.ws::text || ':' || x.n::text, ',' order by x.ws)
   from (select s.week_start as ws, pg_catalog.count(*) as n from public.sessions s
         where s.commitment_id = current_setting('test.run')::uuid group by s.week_start) x)
  || '|' || (select c.sessions_through::text from public.commitments c where c.id = current_setting('test.run')::uuid)
  || '|' || (select pg_catalog.count(*)::text from public.sessions s
             where s.commitment_id in (current_setting('test.gym')::uuid, current_setting('test.walk')::uuid)),
  '2026-11-09:1,2026-11-16:1|2026-11-16|6',
  'a locked week gets no sessions but moves the marker; open weeks get theirs (Gym 3, Walk 3)'
);

select tests.authenticate_as('bob');
select public.set_reminders(current_setting('test.walk')::uuid, array['20:00']::time[]);
select tests.authenticate_as('dave');
select public.set_reminders(current_setting('test.dwalk')::uuid, array['20:00']::time[]);
reset role;

-- ===== Overturn, no freeze (Gym Mon) =====
select pg_temp.checkin('m1', 'gym', 1, '2026-11-16 07:00:00+00');
select pg_temp.ruled_out('m1', '2026-11-16 08:00:00+00');
update public.notifications n set read_at = '2026-11-16 08:30:00+00', push_status = 'sent'
where n.dedupe_key = pg_temp.rkey('ch_m1', 'bob');
select is(
  pg_temp.note(pg_temp.rkey('ch_m1', 'bob')) || ',' || pg_temp.note(pg_temp.rkey('ch_m1', 'carol')),
  'Bob|doesnt_count|-|-|-|true|true|sent,Carol|doesnt_count|-|-|-|false|true|pending',
  'control: bob (read, pushed) and carol hear it didn''t count'
);
select pg_temp.overturn('m1', '2026-11-16 10:00:00+00');
select is(
  pg_temp.note(pg_temp.okey('m1')),
  'Bob|counts|true|false|-|false|true|pending',
  'the owner gets one new pending vote_results row: counts, overturn, no freeze cancelled'
);
select is(
  (select n.target_kind || '|' || (n.target_id = current_setting('test.m1')::uuid)::text
          || '|' || (n.params ->> 'role') || '|' || (n.params ->> 'owner_name')
          || '|' || (n.params ->> 'activity_name') || '|' || (n.params ->> 'group_name')
          || '|' || (n.group_id = current_setting('test.g')::uuid)::text
   from public.notifications n where n.dedupe_key = pg_temp.okey('m1')),
  'checkin|true|owner|Bob|Gym|Trio|true',
  'it targets the check-in, with role, owner name, activity and group'
);
select is(
  pg_temp.note(pg_temp.rkey('ch_m1', 'bob')) || ',' || pg_temp.note(pg_temp.rkey('ch_m1', 'carol')),
  'Bob|doesnt_count|-|-|true|true|true|sent,Carol|doesnt_count|-|-|true|false|true|skipped',
  'both earlier result rows read overturned; read state kept, a sent push stays sent, a pending one is skipped'
);
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.user_id = tests.get_supabase_uid('carol') and n.type = 'vote_results'),
  1, 'the challenger gets no new row'
);

-- ===== Overturn cancels an approved freeze (Gym Wed) =====
select pg_temp.checkin('w1', 'gym', 3, '2026-11-18 07:00:00+00');
select pg_temp.ruled_out('w1', '2026-11-18 08:00:00+00');
select tests.freeze_time('2026-11-18 09:00:00+00');
select tests.authenticate_as('bob');
select pg_catalog.set_config('test.r1', (select r.freeze_request_id from public.request_freeze(
  current_setting('test.gym')::uuid, 'flu', pg_temp.sid('gym', 3), null) r)::text, true);
select tests.freeze_time('2026-11-18 09:01:00+00');
select tests.authenticate_as('alice');
select public.cast_vote('freeze', current_setting('test.r1')::uuid, 'approve');
select tests.freeze_time('2026-11-18 09:01:10+00');
reset role;
select private.close_vote(current_setting('test.r1')::uuid);
select is(pg_temp.note(pg_temp.rkey('r1', 'bob')), 'Bob|approved|-|-|-|false|true|pending',
  'control: bob hears the freeze was approved');
select pg_temp.overturn('w1', '2026-11-18 10:00:00+00');
select is(
  pg_temp.note(pg_temp.okey('w1')),
  'Bob|counts|true|true|-|false|true|pending',
  'the owner''s one new row says the approved freeze is cancelled'
);
select is(
  pg_temp.note(pg_temp.rkey('r1', 'bob')) || ',' || pg_temp.note(pg_temp.rkey('ch_w1', 'bob')),
  'Bob|approved|-|-|true|false|true|skipped,Bob|doesnt_count|-|-|true|false|true|skipped',
  'the freeze result row and the ruling row read overturned; their pending pushes are skipped'
);
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.params ? 'overturned' and n.push_status = 'pending'),
  0, 'no overturned row is left pending a push (only the new row pushes)'
);
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.user_id = tests.get_supabase_uid('bob') and n.dedupe_key like 'overturn:%'),
  2, 'one new row per overturn for the owner (none extra for the freeze)'
);

-- ===== "Vote results" off (Gym Fri) =====
select pg_temp.checkin('f1', 'gym', 5, '2026-11-20 07:00:00+00');
select pg_temp.ruled_out('f1', '2026-11-20 08:00:00+00');
select tests.authenticate_as('bob');
select public.set_notification_pref('vote_results', false);
reset role;
select pg_temp.overturn('f1', '2026-11-20 10:00:00+00');
select is(
  pg_temp.note(pg_temp.okey('f1')),
  'Bob|counts|true|false|-|false|false|-',
  'results off: the row is written with push_wanted false and no push status'
);

-- ===== Times-per-week reminder skips a day already checked in (Q10) =====
select tests.freeze_time('2026-11-16 20:01:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('2026-11-16'), 'control: Mon, nothing counted today, below target: it fires');
select pg_temp.checkin('k1', 'walk', 1, '2026-11-17 08:00:00+00');
select tests.freeze_time('2026-11-17 20:01:00+00');
select is(private.tick_step_6_reminders(), null, 'the reminder step runs clean');
select ok(not pg_temp.fired('2026-11-17'), 'Tue: a counted check-in today (1 of 3): no reminder');
select tests.freeze_time('2026-11-18 20:01:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('2026-11-18'), 'Wed: still below the target, nothing counted today: it fires again');

-- Auckland (NZDT, UTC+13): dave checks in Tue 17 Nov 08:00 local = Mon 16 Nov 19:00 UTC. His
-- 20:00 reminder is Mon 07:00 UTC (Mon) and Tue 07:00 UTC (Tue). The skip reads his local day,
-- not the UTC date.
select pg_temp.checkin('dk1', 'dwalk', 1, '2026-11-16 19:00:00+00');
select tests.freeze_time('2026-11-16 07:01:00+00');
select private.tick_step_6_reminders();
select ok(pg_temp.fired('2026-11-16', 'dwalk'),
  'Auckland Mon: the check-in''s UTC date is Monday but its local day is Tuesday: it fires');
select tests.freeze_time('2026-11-17 07:01:00+00');
select private.tick_step_6_reminders();
select ok(not pg_temp.fired('2026-11-17', 'dwalk'),
  'Auckland Tue: the local day of the check-in: no reminder');

select * from finish();
rollback;
