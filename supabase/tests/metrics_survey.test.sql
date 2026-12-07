-- Success-metric tracking and the 8-week survey (Story 7.5): the metrics table (columns, no user
-- id, no foreign key, RLS, no client grants), the private views (no client grants), the lock
-- writing one row in its transaction for a scored ranked week with known counts, a solo
-- (unranked) week, a week with nobody current at its lock (scored = false, counts filled), a
-- re-run writing nothing new, SM-4 (a nudge followed by a same-day check-in, one checked in the
-- next day, one never), a metrics error that warns and still locks; the survey table (owner-only
-- reads, no client writes), survey_status at 56 vs 55 days and from an ended earlier membership,
-- answer_survey once and idempotent, invalid answers, delete_account removing the answer while the
-- metric rows stay, and the survey view's counts (as deltas: a restored copy of real data may
-- already hold rows).
--
-- Cast: alice (UTC) creates "Crew"; bob, carol and erin join (erin leaves inside week D). dave is
-- alone in "Solo". frank's "Late" has nobody current at D's lock. gus's "Broken" locks with a
-- failing metrics writer. Survey: sam (56 days), sue (55 days), ned (an ended membership 60 days
-- ago and a current one 10 days old), hank (answers, then deletes the account), kim (no
-- membership).
-- Week D = Mon 16 Nov 2026, lock Thu 26 Nov 00:00 UTC. Plans, sessions, check-ins, challenges,
-- freezes and nudges are written directly as the table owner; lock_week and the routines that read
-- the clock get their search_path pointed at test_overrides. survey_status/answer_survey use the
-- transaction's real now(), and the survey fixtures are set relative to pg_catalog.now() (the
-- session's now() is frozen by then).
begin;
set local timezone = 'UTC';
select plan(42);

create temp table survey_before as select * from private.metrics_survey;

select tests.create_supabase_user(u)
from pg_catalog.unnest(array['alice', 'bob', 'carol', 'erin', 'dave', 'frank', 'gus',
                             'sam', 'sue', 'ned', 'hank', 'kim']) u;

-- ===== Shape and grants (AD-3, AD-16) =====
select columns_are('private', 'group_week_metrics',
  array['id', 'group_id', 'week_start', 'scored', 'ranked', 'members_current', 'members_scored',
        'members_at_100', 'active_checkers', 'planned_sessions', 'frozen_sessions',
        'checkins_total', 'checkins_counted', 'checkins_extra', 'checkins_late', 'misses',
        'challenges_opened', 'rulings_fake', 'rulings_real', 'overturns', 'freezes_requested',
        'freezes_approved', 'freezes_denied', 'nudged_sessions', 'nudged_sessions_done',
        'created_at'],
  'group_week_metrics has the story''s columns and no user id');
select ok(
  not exists (select 1 from pg_catalog.pg_constraint c
              where c.conrelid = 'private.group_week_metrics'::regclass and c.contype = 'f'),
  'group_week_metrics has no foreign key, so rows outlive group and account deletion');
select ok(
  exists (select 1 from pg_catalog.pg_constraint c
          where c.conrelid = 'private.group_week_metrics'::regclass and c.contype = 'u'
            and pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (group_id, week_start)'),
  'one row per (group_id, week_start)');
select ok(
  (select c.relrowsecurity from pg_catalog.pg_class c
   where c.oid = 'private.group_week_metrics'::regclass),
  'group_week_metrics has RLS on');
select ok(
  (select bool_and(not has_table_privilege(r.role, t.tbl, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
   from (values ('anon'), ('authenticated')) r(role)
   cross join (values ('private.group_week_metrics'), ('private.metrics_weekly'),
                      ('private.metrics_survey')) t(tbl)),
  'anon and authenticated have no privilege on the metrics table or either view');
select ok(
  (select bool_and(not has_function_privilege(r.role, f.fn, 'EXECUTE'))
   from (values ('public'), ('anon'), ('authenticated')) r(role)
   cross join (values ('private.write_group_week_metrics(uuid, date, timestamp with time zone)'),
                      ('private.lock_week(uuid, date)')) f(fn)),
  'no client role can execute the metrics writer or the lock');
select ok(
  has_table_privilege('authenticated', 'public.survey_responses', 'SELECT')
  and not has_table_privilege('authenticated', 'public.survey_responses', 'INSERT, UPDATE, DELETE, TRUNCATE')
  and not has_table_privilege('anon', 'public.survey_responses', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'),
  'survey_responses: authenticated may only read; anon nothing');
select ok(
  (select bool_and(p.prosecdef and 'search_path=""' = any (p.proconfig)) from pg_catalog.pg_proc p
   where p.oid in ('public.survey_status()'::regprocedure, 'public.answer_survey(text)'::regprocedure))
  and has_function_privilege('authenticated', 'public.survey_status()', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.answer_survey(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.survey_status()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.answer_survey(text)', 'EXECUTE'),
  'the survey RPCs are definer with an empty search_path, for authenticated only');
select ok(
  (select pg_catalog.strpos(p.prosrc, 'private.write_group_week_metrics(')
            < pg_catalog.strpos(p.prosrc, 'set locked_at = now()')
   from pg_catalog.pg_proc p where p.oid = 'private.lock_week(uuid, date)'::regprocedure),
  'lock_week writes the metrics row before it sets locked_at');

-- ===== Fixtures =====
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'UTC');
select tests.authenticate_as('erin');
select public.save_profile('Erin', 'UTC');
select tests.authenticate_as('dave');
select public.save_profile('Dave', 'UTC');
select tests.authenticate_as('frank');
select public.save_profile('Frank', 'UTC');
select tests.authenticate_as('gus');
select public.save_profile('Gus', 'UTC');
select tests.authenticate_as('sam');
select public.save_profile('Sam', 'UTC');
select tests.authenticate_as('sue');
select public.save_profile('Sue', 'UTC');
select tests.authenticate_as('ned');
select public.save_profile('Ned', 'UTC');
select tests.authenticate_as('hank');
select public.save_profile('Hank', 'UTC');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.g1', public.create_group('Crew')::text, true);
select pg_catalog.set_config('test.code', (select code from public.create_invite(current_setting('test.g1')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('carol');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('erin');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('dave');
select pg_catalog.set_config('test.g2', public.create_group('Solo')::text, true);
select tests.authenticate_as('frank');
select pg_catalog.set_config('test.g3', public.create_group('Late')::text, true);
select tests.authenticate_as('gus');
select pg_catalog.set_config('test.g4', public.create_group('Broken')::text, true);

reset role;
update public.memberships set joined_at = '2026-10-01 00:00:00+00'
where group_id in (current_setting('test.g1')::uuid, current_setting('test.g2')::uuid,
                   current_setting('test.g4')::uuid);
-- frank joins "Late" after D's lock: nobody was current then.
update public.memberships set joined_at = '2026-11-27 00:00:00+00'
where group_id = current_setting('test.g3')::uuid;
-- erin leaves inside week D (before the lock).
update public.memberships set ended_at = '2026-11-18 12:00:00+00', end_reason = 'left'
where group_id = current_setting('test.g1')::uuid and user_id = tests.get_supabase_uid('erin');

alter function private.lock_week(uuid, date) set search_path = test_overrides, pg_catalog;
alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function private.current_streak(uuid) set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;

-- A habit with one version (from 26 Oct): fixed days p_days, or times per week p_target.
create function pg_temp.add_plan(p_user text, p_group text, p_preset text, p_days smallint[],
                                 p_target smallint)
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
  where m.group_id = v_group and m.user_id = v_uid
  order by m.ended_at nulls first
  limit 1;
  insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, schedule_type)
  values (v_group, v_membership, v_uid, 'commitment', v_activity,
          case when p_days is null then 'times_per_week' else 'fixed_days' end)
  returning id into v_id;
  insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days, target)
  values (v_id, v_group, '2026-10-26', p_days, p_target);
  return v_id;
end;
$$;

-- A UTC session in week D: a fixed day (slot = ISO weekday) or a whole-week row (p_day false).
create function pg_temp.add_session(p_commitment uuid, p_slot integer, p_day boolean)
returns uuid
language sql
as $$
  insert into public.sessions (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
  select c.group_id, c.membership_id, c.user_id, c.id, '2026-11-16', p_slot::smallint,
         case when p_day then ('2026-11-16'::date + p_slot - 1)::timestamp at time zone 'UTC'
              else '2026-11-16 00:00:00+00'::timestamptz end,
         case when p_day then ('2026-11-16'::date + p_slot)::timestamp at time zone 'UTC'
              else '2026-11-23 00:00:00+00'::timestamptz end
  from public.commitments c
  where c.id = p_commitment
  returning id;
$$;

-- A check-in at p_at: on a session, or (p_session null) an extra of the commitment.
create function pg_temp.check_in(p_commitment uuid, p_session uuid, p_at timestamptz,
                                 p_late boolean default false)
returns uuid
language sql
as $$
  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
  select pg_catalog.gen_random_uuid(), c.group_id, c.user_id, c.id, p_session, p_at, p_at, p_at, p_late
  from public.commitments c
  where c.id = p_commitment
  returning id;
$$;

-- A closed (or cancelled) challenge on a check-in by p_by.
create function pg_temp.challenge(p_checkin uuid, p_by text, p_status text)
returns uuid
language sql
as $$
  insert into public.challenges
    (group_id, checkin_id, challenger_id, subject_user_id, opened_at, closes_at, closed_at, status,
     fake_count, real_count)
  select c.group_id, c.id, tests.get_supabase_uid(p_by), c.user_id, c.counted_at + interval '1 hour',
         c.counted_at + interval '25 hours', c.counted_at + interval '2 hours', p_status,
         case when p_status in ('fake', 'real') then 1 end,
         case when p_status in ('fake', 'real') then 0 end
  from public.checkins c
  where c.id = p_checkin
  returning id;
$$;

-- A closed freeze request on a session.
create function pg_temp.freeze(p_session uuid, p_status text)
returns void
language sql
as $$
  insert into public.freeze_requests (group_id, requester_id, commitment_id, session_id, week_start, reason,
                                      opened_at, closes_at, closed_at, status)
  select s.group_id, s.user_id, s.commitment_id, s.id, s.week_start, 'flu',
         s.starts_at - interval '1 day', s.starts_at, s.starts_at, p_status
  from public.sessions s where s.id = p_session;
$$;

-- A 19:00 nudge on a session, created at p_at.
create function pg_temp.nudge(p_session uuid, p_at timestamptz)
returns void
language sql
as $$
  insert into public.notifications (user_id, group_id, type, session_id, params, dedupe_key, created_at)
  select s.user_id, s.group_id, 'nudge', s.id, '{}'::jsonb, 'nudge:' || s.id::text, p_at
  from public.sessions s where s.id = p_session;
$$;

-- The week's metrics row of a group, as text (every count, in column order).
create function pg_temp.metrics(p_group text)
returns text
language sql
as $$
  select m.scored || '|' || m.ranked || '|' || m.members_current || ',' || m.members_scored || ','
         || m.members_at_100 || '|active ' || m.active_checkers || '|planned ' || m.planned_sessions
         || ' frozen ' || m.frozen_sessions || ' misses ' || m.misses || '|checkins '
         || m.checkins_total || ' counted ' || m.checkins_counted || ' extra ' || m.checkins_extra
         || ' late ' || m.checkins_late || '|challenges ' || m.challenges_opened || ' fake '
         || m.rulings_fake || ' real ' || m.rulings_real || ' overturns ' || m.overturns
         || '|freezes ' || m.freezes_requested || ' approved ' || m.freezes_approved || ' denied '
         || m.freezes_denied || '|nudged ' || m.nudged_sessions || ' done ' || m.nudged_sessions_done
  from private.group_week_metrics m
  where m.group_id = current_setting('test.' || p_group)::uuid
    and m.week_start = '2026-11-16';
$$;

-- ----- Crew, week D -----
-- alice: Gym Mon/Wed/Fri, all three done; a late extra on Tue; extras just outside the week.
select pg_catalog.set_config('test.agym', pg_temp.add_plan('alice', 'g1', 'gym', array[1, 3, 5]::smallint[], null)::text, true);
select pg_catalog.set_config('test.amon', pg_temp.add_session(current_setting('test.agym')::uuid, 1, true)::text, true);
select pg_catalog.set_config('test.awed', pg_temp.add_session(current_setting('test.agym')::uuid, 3, true)::text, true);
select pg_catalog.set_config('test.afri', pg_temp.add_session(current_setting('test.agym')::uuid, 5, true)::text, true);
select pg_temp.check_in(current_setting('test.agym')::uuid, current_setting('test.amon')::uuid, '2026-11-16 10:00:00+00');
select pg_catalog.set_config('test.awedc', pg_temp.check_in(current_setting('test.agym')::uuid, current_setting('test.awed')::uuid, '2026-11-18 10:00:00+00')::text, true);
select pg_temp.check_in(current_setting('test.agym')::uuid, current_setting('test.afri')::uuid, '2026-11-20 10:00:00+00');
select pg_temp.check_in(current_setting('test.agym')::uuid, null, '2026-11-17 10:00:00+00', true);
select pg_temp.check_in(current_setting('test.agym')::uuid, null, '2026-11-15 23:30:00+00');
select pg_temp.check_in(current_setting('test.agym')::uuid, null, '2026-11-23 00:30:00+00');
-- A cancelled challenge on alice's Wednesday.
select pg_temp.challenge(current_setting('test.awedc')::uuid, 'bob', 'cancelled');

-- bob: Gym Mon/Wed/Fri. Mon done (challenged, ruled real); Wed frozen; Fri denied freeze, nudged,
-- missed.
select pg_catalog.set_config('test.bgym', pg_temp.add_plan('bob', 'g1', 'gym', array[1, 3, 5]::smallint[], null)::text, true);
select pg_catalog.set_config('test.bmon', pg_temp.add_session(current_setting('test.bgym')::uuid, 1, true)::text, true);
select pg_catalog.set_config('test.bwed', pg_temp.add_session(current_setting('test.bgym')::uuid, 3, true)::text, true);
select pg_catalog.set_config('test.bfri', pg_temp.add_session(current_setting('test.bgym')::uuid, 5, true)::text, true);
select pg_temp.challenge(
  pg_temp.check_in(current_setting('test.bgym')::uuid, current_setting('test.bmon')::uuid, '2026-11-16 08:00:00+00'),
  'alice', 'real');
select pg_temp.freeze(current_setting('test.bwed')::uuid, 'approved');
select pg_temp.freeze(current_setting('test.bfri')::uuid, 'denied');
select pg_temp.nudge(current_setting('test.bfri')::uuid, '2026-11-20 19:00:00+00');

-- carol: Run 2x a week. Slot 1 nudged Thu 19:00, checked in Thu 19:30 (same day). Slot 2 nudged
-- Fri 19:00, checked in Sat 09:00 (next day), ruled Fake and overturned. A withdrawn freeze.
select pg_catalog.set_config('test.crun', pg_temp.add_plan('carol', 'g1', 'run', null, 2::smallint)::text, true);
select pg_catalog.set_config('test.cs1', pg_temp.add_session(current_setting('test.crun')::uuid, 1, false)::text, true);
select pg_catalog.set_config('test.cs2', pg_temp.add_session(current_setting('test.crun')::uuid, 2, false)::text, true);
select pg_temp.nudge(current_setting('test.cs1')::uuid, '2026-11-19 19:00:00+00');
select pg_temp.check_in(current_setting('test.crun')::uuid, current_setting('test.cs1')::uuid, '2026-11-19 19:30:00+00');
select pg_temp.nudge(current_setting('test.cs2')::uuid, '2026-11-20 19:00:00+00');
insert into public.overturns (group_id, challenge_id, admin_id)
select current_setting('test.g1')::uuid,
       pg_temp.challenge(
         pg_temp.check_in(current_setting('test.crun')::uuid, current_setting('test.cs2')::uuid, '2026-11-21 09:00:00+00'),
         'bob', 'fake'),
       tests.get_supabase_uid('alice');
select pg_temp.freeze(current_setting('test.cs2')::uuid, 'withdrawn');

-- erin (left Wed): one extra on Tue, ruled Fake (not overturned).
select pg_catalog.set_config('test.ewalk', pg_temp.add_plan('erin', 'g1', 'walk', null, 3::smallint)::text, true);
select pg_temp.challenge(
  pg_temp.check_in(current_setting('test.ewalk')::uuid, null, '2026-11-17 07:00:00+00'),
  'alice', 'fake');

-- ----- Solo: dave, Gym Mon, done. Broken: gus, nothing. -----
select pg_catalog.set_config('test.dgym', pg_temp.add_plan('dave', 'g2', 'gym', array[1]::smallint[], null)::text, true);
select pg_temp.check_in(current_setting('test.dgym')::uuid,
  pg_temp.add_session(current_setting('test.dgym')::uuid, 1, true), '2026-11-16 09:00:00+00');

select private.ensure_group_week(g, '2026-11-16')
from pg_catalog.unnest(array[current_setting('test.g1')::uuid, current_setting('test.g2')::uuid,
                             current_setting('test.g3')::uuid, current_setting('test.g4')::uuid]) g;

-- ===== The lock writes the row (tick step 5) =====
select tests.freeze_time('2026-11-26 00:05:00+00');
select is(private.lock_week(current_setting('test.g1')::uuid, '2026-11-16'), true, 'Crew locks week D');
select is(
  pg_temp.metrics('g1'),
  'true|true|3,3,2|active 3|planned 8 frozen 1 misses 1|checkins 8 counted 6 extra 2 late 1'
  || '|challenges 4 fake 2 real 1 overturns 1|freezes 3 approved 1 denied 1|nudged 3 done 1',
  'scored ranked week: members 3/3/2 at 100, 3 active (a ruled-out leaver left out), sessions, '
  || 'check-ins in the week only, challenges, rulings, overturns, freezes, SM-4 (same day 1 of 3)');
select is(
  (select pg_catalog.count(*)::integer from public.week_results wr
   where wr.group_id = current_setting('test.g1')::uuid and wr.week_start = '2026-11-16'),
  3, 'the frozen results were written in the same lock');
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.group_id = current_setting('test.g1')::uuid and n.type = 'nudge'),
  3, 'the nudge rows are still there at the lock (step 7 prunes later)');

select is(private.lock_week(current_setting('test.g2')::uuid, '2026-11-16'), true, 'Solo locks week D');
select is(
  pg_temp.metrics('g2'),
  'true|false|1,1,1|active 1|planned 1 frozen 0 misses 0|checkins 1 counted 1 extra 0 late 0'
  || '|challenges 0 fake 0 real 0 overturns 0|freezes 0 approved 0 denied 0|nudged 0 done 0',
  'solo week: scored, not ranked, counts filled');

select is(private.lock_week(current_setting('test.g3')::uuid, '2026-11-16'), true, 'Late locks week D');
select is(
  pg_temp.metrics('g3'),
  'false|false|0,0,0|active 0|planned 0 frozen 0 misses 0|checkins 0 counted 0 extra 0 late 0'
  || '|challenges 0 fake 0 real 0 overturns 0|freezes 0 approved 0 denied 0|nudged 0 done 0',
  'nobody current at the lock: scored = false, member counts filled with 0');

-- Re-runs write nothing new.
select tests.freeze_time('2026-11-26 00:10:00+00');
select pg_temp.check_in(current_setting('test.agym')::uuid, null, '2026-11-22 10:00:00+00');
select is(private.lock_week(current_setting('test.g1')::uuid, '2026-11-16'), false,
  're-run: lock_week on a locked week returns false');
select private.write_group_week_metrics(current_setting('test.g1')::uuid, '2026-11-16', '2026-11-26 00:00:00+00');
select is(
  (select pg_catalog.count(*)::integer || ' ' || min(m.checkins_total) from private.group_week_metrics m
   where m.group_id = current_setting('test.g1')::uuid),
  '1 8', 're-run: still one row, counts unchanged (a later write does nothing)');

-- A failing metrics writer warns and never blocks the lock.
create or replace function private.write_group_week_metrics(p_group_id uuid, p_week_start date, p_lock_at timestamptz)
returns void
language plpgsql
set search_path = ''
as $$ begin raise exception 'boom'; end; $$;
select is(private.lock_week(current_setting('test.g4')::uuid, '2026-11-16'), true,
  'a failing metrics writer: the week still locks');
select ok(
  (select gw.locked_at is not null from public.group_weeks gw
   where gw.group_id = current_setting('test.g4')::uuid and gw.week_start = '2026-11-16')
  and exists (select 1 from public.group_week_results gr
              where gr.group_id = current_setting('test.g4')::uuid and gr.week_start = '2026-11-16')
  and not exists (select 1 from private.group_week_metrics m
                  where m.group_id = current_setting('test.g4')::uuid),
  'a failing metrics writer: locked_at and the results are written, no metrics row');

-- ===== metrics_weekly =====
select is(
  (select v.sm1_active_checkers || '|' || v.sm2_share_at_100 || '|' || v.sm4_nudge_rate || '|'
          || v.smc1_challenge_rate || '|' || v.smc1_over_5pct || '|' || v.smc2_freezes_per_member
          || '|' || v.smc2_denial_rate || '|' || v.smc3_planned_per_scored_member || '|'
          || v.smc4_checkins_total || '|' || v.smc4_checkins_extra
   from private.metrics_weekly v
   where v.group_id = current_setting('test.g1')::uuid and v.week_start = '2026-11-16'),
  '3|0.667|0.333|0.500|true|1.00|0.500|2.67|8|2',
  'metrics_weekly: SM-1, SM-2, SM-4, SM-C1 (flagged over 5%), SM-C2, SM-C3, SM-C4');
select is(
  (select coalesce(v.sm4_nudge_rate::text, 'null') || '|' || v.smc1_over_5pct
   from private.metrics_weekly v
   where v.group_id = current_setting('test.g3')::uuid and v.week_start = '2026-11-16'),
  'null|false', 'metrics_weekly: a rate with a zero base is null, not an error');

-- ===== The survey =====
select tests.authenticate_as('sam');
select pg_catalog.set_config('test.s1', public.create_group('Sam')::text, true);
select tests.authenticate_as('sue');
select pg_catalog.set_config('test.s2', public.create_group('Sue')::text, true);
select tests.authenticate_as('ned');
select pg_catalog.set_config('test.s3', public.create_group('Ned new')::text, true);
select tests.authenticate_as('hank');
select pg_catalog.set_config('test.s4', public.create_group('Hank')::text, true);
reset role;
update public.memberships set joined_at = pg_catalog.now() - interval '56 days'
where group_id = current_setting('test.s1')::uuid;
update public.memberships set joined_at = pg_catalog.now() - interval '55 days'
where group_id = current_setting('test.s2')::uuid;
update public.memberships set joined_at = pg_catalog.now() - interval '10 days'
where group_id = current_setting('test.s3')::uuid;
update public.memberships set joined_at = pg_catalog.now() - interval '70 days'
where group_id = current_setting('test.s4')::uuid;
-- ned's earlier membership (in Sam's group), ended long ago.
insert into public.memberships (group_id, user_id, role, joined_at, ended_at, end_reason)
values (current_setting('test.s1')::uuid, tests.get_supabase_uid('ned'), 'member',
        pg_catalog.now() - interval '60 days', pg_catalog.now() - interval '50 days', 'left');

select tests.authenticate_as('sam');
select is((select s.due from public.survey_status() s), true, 'due at exactly 56 days');
select tests.authenticate_as('sue');
select is((select s.due from public.survey_status() s), false, 'not due at 55 days');
select tests.authenticate_as('ned');
select is((select s.due from public.survey_status() s), true,
  'due from an ended earlier membership, though the current one is 10 days old');
select tests.authenticate_as('kim');
select is((select s.due from public.survey_status() s), false, 'no membership: not due');

select tests.authenticate_as('sam');
select is((public.answer_survey('more')).answer, 'more', 'answer_survey stores the answer');
select is((public.answer_survey('less')).answer, 'more', 'a second call returns the stored row unchanged');
select is((select s.due from public.survey_status() s), false, 'answered: not due any more');
select throws_ok($$ select public.answer_survey('maybe') $$, 'invalid_answer', 'an unknown answer is rejected');
select throws_ok($$ insert into public.survey_responses (user_id, answer) values (auth.uid(), 'less') $$,
  '42501', null, 'no client insert');
select is((select pg_catalog.count(*)::integer from public.survey_responses), 1, 'sam reads only the own row');

select tests.authenticate_as('ned');
select is((public.answer_survey('dismissed')).answer, 'dismissed', 'a dismissal is stored as dismissed');
select is(
  (select pg_catalog.count(*)::integer from public.survey_responses r
   where r.user_id = tests.get_supabase_uid('sam')),
  0, 'owner-only: ned cannot read sam''s answer');
select is((select s.due from public.survey_status() s), false, 'dismissed: never due again');

select tests.authenticate_as('hank');
select is((public.answer_survey('same')).answer, 'same', 'hank answers');

-- The view's counts, as deltas over what this file wrote.
reset role;
select is(
  (select (a.more_often - b.more_often) || ' ' || (a.about_the_same - b.about_the_same) || ' '
          || (a.less_often - b.less_often) || ' ' || (a.dismissed - b.dismissed) || ' '
          || (a.answered - b.answered)
   from private.metrics_survey a, survey_before b),
  '1 1 0 1 2', 'metrics_survey: answers by option (dismissed apart from real answers)');
select ok(
  (select a.members_due - b.members_due >= 3 and a.response_rate is not null
          and a.share_more_often is not null
   from private.metrics_survey a, survey_before b),
  'metrics_survey: members due (sam, ned, hank and older fixtures) and the rates');

-- ===== delete_account removes the answer; metric rows stay =====
create temp table metrics_before as
select pg_catalog.count(*)::integer as n from private.group_week_metrics m
where m.group_id = any (array[current_setting('test.g1')::uuid, current_setting('test.g2')::uuid,
                              current_setting('test.g3')::uuid]);
select tests.authenticate_as('hank');
select public.delete_account();
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.survey_responses r
   where r.user_id = tests.get_supabase_uid('hank')),
  0, 'delete_account deletes the survey answer');
select is(
  (select pg_catalog.count(*)::integer from private.group_week_metrics m
   where m.group_id = any (array[current_setting('test.g1')::uuid, current_setting('test.g2')::uuid,
                                 current_setting('test.g3')::uuid])),
  (select n from metrics_before), 'metric rows stay after an account deletion');

-- dave deletes his account: Solo (his only group) is deleted, its metrics row stays.
select tests.authenticate_as('dave');
select public.delete_account();
reset role;
select ok(
  not exists (select 1 from public.groups g where g.id = current_setting('test.g2')::uuid)
  and pg_temp.metrics('g2') is not null,
  'the last member''s deletion removes the group; its metrics row stays');

select * from finish();
rollback;
