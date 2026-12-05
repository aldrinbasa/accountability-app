-- Overtaken alert (Story 6.7): post_checkin queues one `overtaken` row per passed member (params
-- group_name and passer_name, target null/null, week_start, recipient-named dedupe key with the
-- recipient-local date); a second pass the same recipient-local day writes none (same or other
-- passer); the recipient's next local day writes one (a Tokyo recipient, UTC poster); another group
-- the same day writes one; tied -> ahead, a late check-in, an extra, a waiting group, an idempotent
-- replay and an unscored member write none; a ruling, an overturn and a freeze result that reorder
-- the Board write none; a week whose group_weeks.locked_at is set refuses with week_locked.
--
-- Cast (memberships back-dated to 1 Oct; week W = Mon 16 Nov 2026, locks Thu 26 Nov):
--   "Crew": alice (admin, UTC), bob (UTC), carol (Asia/Tokyo), dave (UTC), erin (UTC), hank (UTC,
--           no plan: unscored).
--   "Duo":  alice (admin), bob.
--   "Solo": frank (a waiting group).
-- Every plan is times per week with whole-week rows written directly (erin also has a Saturday
-- Saturday fixed-day habit for her freeze); earlier check-ins are written directly as the table owner. The
-- routines that read the clock get their search_path pointed at test_overrides.
begin;
set local timezone = 'UTC';
select plan(24);

select tests.create_supabase_user(u)
from pg_catalog.unnest(array['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'hank']) u;

-- ===== Profiles and groups =====
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'Asia/Tokyo');
select tests.authenticate_as('dave');
select public.save_profile('Dave', 'UTC');
select tests.authenticate_as('erin');
select public.save_profile('Erin', 'UTC');
select tests.authenticate_as('frank');
select public.save_profile('Frank', 'UTC');
select tests.authenticate_as('hank');
select public.save_profile('Hank', 'UTC');

select tests.authenticate_as('alice');
select pg_catalog.set_config('test.crew', public.create_group('Crew')::text, true);
select pg_catalog.set_config('test.code', (select code from public.create_invite(current_setting('test.crew')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('carol');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('dave');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('erin');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('hank');
select public.join_group(current_setting('test.code'));

select tests.authenticate_as('alice');
select pg_catalog.set_config('test.duo', public.create_group('Duo')::text, true);
select pg_catalog.set_config('test.code', (select code from public.create_invite(current_setting('test.duo')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.code'));

select tests.authenticate_as('frank');
select pg_catalog.set_config('test.solo', public.create_group('Solo')::text, true);

reset role;
update public.memberships set joined_at = '2026-10-01 00:00:00+00';

alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function public.post_checkin(uuid, uuid, timestamptz, text) set search_path = test_overrides, pg_catalog;
alter function public.create_challenge(uuid) set search_path = test_overrides, pg_catalog;
alter function public.cast_vote(text, uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.close_vote(uuid) set search_path = test_overrides, pg_catalog;
alter function public.overturn_ruling(uuid) set search_path = test_overrides, pg_catalog;
alter function public.request_freeze(uuid, text, uuid, date) set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;
alter function private.checkin_challenge_until(uuid, timestamptz) set search_path = test_overrides, pg_catalog;
alter function private.current_streak(uuid) set search_path = test_overrides, pg_catalog;

-- A commitment (setting name p_name): times per week with p_rows whole-week rows in W, or with
-- p_day a fixed day (ISO weekday) with that one session.
create function pg_temp.plan(p_name text, p_user text, p_group text, p_preset text,
                             p_rows integer, p_day integer default null)
returns void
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
  insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, schedule_type)
  values (v_group, v_membership, v_uid, 'commitment', v_activity,
          case when p_day is null then 'times_per_week' else 'fixed_days' end)
  returning id into v_id;
  insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days, target)
  values (v_id, v_group, '2026-11-16',
          case when p_day is null then null else array[p_day]::smallint[] end,
          case when p_day is null then p_rows::smallint else null end);
  if p_day is null then
    insert into public.sessions (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
    select v_group, v_membership, v_uid, v_id, '2026-11-16', g::smallint,
           '2026-11-16 00:00:00+00', '2026-11-23 00:00:00+00'
    from pg_catalog.generate_series(1, p_rows) g;
  else
    insert into public.sessions (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
    values (v_group, v_membership, v_uid, v_id, '2026-11-16', p_day::smallint,
            ('2026-11-16'::date + p_day - 1)::timestamp at time zone 'UTC',
            ('2026-11-16'::date + p_day)::timestamp at time zone 'UTC');
  end if;
  perform pg_catalog.set_config('test.' || p_name, v_id::text, true);
end;
$$;

-- A counted check-in written directly on the commitment's lowest open row (no notification path).
create function pg_temp.done(p_commitment text, p_at timestamptz)
returns void
language sql
as $$
  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
  select pg_catalog.gen_random_uuid(), s.group_id, s.user_id, s.commitment_id, s.id, p_at, p_at, p_at, false
  from public.sessions s
  where s.commitment_id = current_setting('test.' || p_commitment)::uuid
    and not exists (select 1 from public.checkins c where c.session_id = s.id)
  order by s.slot
  limit 1;
$$;

-- p_user posts check-in p_id (setting) on p_commitment (setting) taken at p_captured; returns the
-- number of members it passed.
create function pg_temp.post(p_user text, p_id text, p_commitment text, p_captured timestamptz)
returns integer
language plpgsql
as $$
declare
  v_n integer;
begin
  perform tests.authenticate_as(p_user);
  select pg_catalog.cardinality(r.passed_user_ids) into v_n
  from public.post_checkin(current_setting('test.' || p_id)::uuid,
    current_setting('test.' || p_commitment)::uuid, p_captured, 'secret caption') r;
  reset role;
  return v_n;
end;
$$;

-- A user's overtaken rows as "group:passer:date" (date = the dedupe key's last part), by group then key.
create function pg_temp.ot(p_user text)
returns text
language sql
as $$
  select coalesce(pg_catalog.string_agg(
    (n.params ->> 'group_name') || ':' || (n.params ->> 'passer_name') || ':'
      || pg_catalog.split_part(n.dedupe_key, ':', 4),
    ',' order by n.params ->> 'group_name', n.dedupe_key), '')
  from public.notifications n
  where n.type = 'overtaken' and n.user_id = tests.get_supabase_uid(p_user);
$$;

create function pg_temp.ot_count()
returns integer
language sql
as $$
  select pg_catalog.count(*)::integer from public.notifications n where n.type = 'overtaken';
$$;

-- ===== Plans for W =====
-- alice: three one-row habits (0 of 3). bob and carol: Gym 4 rows, 1 done (25). dave: Gym 1 row
-- (0). erin: Gym 1 row plus a Saturday Yoga (0 of 2). hank: nothing. Duo: alice Run 1 row (0),
-- bob Run 2 rows, 1 done (50). Solo: frank Gym 2 rows, 1 done.
select pg_temp.plan('a1', 'alice', 'crew', 'walk', 1);
select pg_temp.plan('a2', 'alice', 'crew', 'read', 1);
select pg_temp.plan('a3', 'alice', 'crew', 'yoga', 1);
select pg_temp.plan('b', 'bob', 'crew', 'gym', 4);
select pg_temp.plan('c', 'carol', 'crew', 'gym', 4);
select pg_temp.plan('d', 'dave', 'crew', 'gym', 1);
select pg_temp.plan('e1', 'erin', 'crew', 'gym', 1);
select pg_temp.plan('e2', 'erin', 'crew', 'run', null, 6);
select pg_temp.plan('da', 'alice', 'duo', 'run', 1);
select pg_temp.plan('db', 'bob', 'duo', 'run', 2);
select pg_temp.plan('f', 'frank', 'solo', 'gym', 2);
select pg_temp.done('b', '2026-11-16 09:00:00+00');
select pg_temp.done('c', '2026-11-16 09:00:00+00');
select pg_temp.done('db', '2026-11-16 09:00:00+00');
select pg_temp.done('f', '2026-11-16 09:00:00+00');

-- Photos for every post (Storage, as service_role).
select pg_catalog.set_config('test.' || p.id, p.uuid, true)
from (values ('p1', '00000000-0000-4000-a000-0000000067a1'), ('p2', '00000000-0000-4000-a000-0000000067a2'),
             ('p3', '00000000-0000-4000-a000-0000000067a3'), ('p4', '00000000-0000-4000-a000-0000000067a4'),
             ('p5', '00000000-0000-4000-a000-0000000067a5'), ('p6', '00000000-0000-4000-a000-0000000067a6'),
             ('p7', '00000000-0000-4000-a000-0000000067a7'), ('p8', '00000000-0000-4000-a000-0000000067a8')) p(id, uuid);
set local role service_role;
insert into storage.objects (bucket_id, name, owner_id)
select 'checkins', current_setting('test.' || p.grp) || '/' || current_setting('test.' || p.id) || '/' || s.size || '.webp',
       tests.get_supabase_uid(p.owner)::text
from (values ('p1', 'alice', 'crew'), ('p2', 'erin', 'crew'), ('p3', 'alice', 'crew'),
             ('p4', 'alice', 'duo'), ('p5', 'dave', 'crew'), ('p6', 'alice', 'crew'),
             ('p7', 'frank', 'solo'), ('p8', 'alice', 'crew')) p(id, owner, grp)
cross join (values ('1080'), ('360')) s(size);
reset role;

-- ===== Pass: Fri 20 Nov 12:00 UTC, alice 1 of 3 = 33 passes bob and carol (25) =====
select tests.freeze_time('2026-11-20 12:00:00+00');
select is(pg_temp.post('alice', 'p1', 'a1', '2026-11-20 11:59:00+00'), 2,
  'alice''s on-time post passes bob and carol');
select is(pg_temp.ot('bob') || '|' || pg_temp.ot('carol'),
  'Crew:Alice:2026-11-20|Crew:Alice:2026-11-20',
  'one overtaken row each, naming the group and the passer, carol''s date in Tokyo (21:00 Fri)');
select is(
  (select pg_catalog.string_agg(
     n.group_id::text || '|' || coalesce(n.target_kind, 'null') || '|' || coalesce(n.target_id::text, 'null')
     || '|' || n.week_start || '|' || coalesce(n.session_id::text, 'null') || '|' || coalesce(n.reminder_id::text, 'null')
     || '|' || n.dedupe_key || '|' || n.push_status || '|' || n.push_wanted::text
     || '|' || (select pg_catalog.string_agg(k, ',' order by k) from pg_catalog.jsonb_object_keys(n.params) k),
     ';')
   from public.notifications n
   where n.type = 'overtaken' and n.user_id = tests.get_supabase_uid('bob')),
  current_setting('test.crew') || '|null|null|2026-11-16|null|null|overtaken:' || current_setting('test.crew')
  || ':' || tests.get_supabase_uid('bob') || ':2026-11-20|pending|true|group_name,passer_name',
  'the row: no target, the check-in''s week, no session or reminder, recipient-named key, pending push, only group_name and passer_name'
);
select is(pg_temp.ot('dave') || '|' || pg_temp.ot('erin'), '|',
  'tied -> ahead is not a pass: dave and erin (tied with alice at 0) get nothing');
select is(pg_temp.ot('hank'), '', 'an unscored member gets nothing');

-- ===== Other passer, same day: 12:30 erin 1 of 2 = 50 passes alice, bob and carol =====
-- alice has "Overtaken" off first (Story 6.8 prefs through the real producer; Epic 6 retro F5).
select tests.authenticate_as('alice');
select public.set_notification_pref('overtaken', false);
reset role;
select tests.freeze_time('2026-11-20 12:30:00+00');
select is(pg_temp.post('erin', 'p2', 'e1', '2026-11-20 12:29:00+00'), 3,
  'erin passes alice, bob and carol');
select is(pg_temp.ot('alice') || '|' || pg_temp.ot('bob') || '|' || pg_temp.ot('carol'),
  'Crew:Erin:2026-11-20|Crew:Alice:2026-11-20|Crew:Alice:2026-11-20',
  'alice gets her first row; bob and carol were already told today (dedupe), still naming the first passer');
select is(
  (select n.push_wanted::text || ':' || coalesce(n.push_status, '-') from public.notifications n
   where n.type = 'overtaken' and n.user_id = tests.get_supabase_uid('alice')),
  'false:-', 'post_checkin with "Overtaken" off: alice''s row is written unwanted (no push status)');

-- ===== Next recipient-local day: 16:00 UTC = Sat 01:00 in Tokyo =====
-- bob and carol move back ahead (2 of 4 = 50, 2 done, ahead of erin's 50 with 1 done).
select pg_temp.done('b', '2026-11-20 15:00:00+00');
select pg_temp.done('c', '2026-11-20 15:00:00+00');
select tests.freeze_time('2026-11-20 16:00:00+00');
select is(pg_temp.post('alice', 'p3', 'a2', '2026-11-20 15:59:00+00'), 3,
  'alice (2 of 3 = 67) passes bob, carol and erin');
select is(pg_temp.ot('bob') || '|' || pg_temp.ot('carol') || '|' || pg_temp.ot('erin'),
  'Crew:Alice:2026-11-20|Crew:Alice:2026-11-20,Crew:Alice:2026-11-21|Crew:Alice:2026-11-20',
  'bob (UTC, same day) gets none; carol''s Tokyo day is Saturday, a new row; erin her first');
select is(
  (select n.dedupe_key from public.notifications n
   where n.type = 'overtaken' and n.user_id = tests.get_supabase_uid('erin')),
  'overtaken:' || current_setting('test.crew') || ':' || tests.get_supabase_uid('erin') || ':2026-11-20',
  'a UTC recipient''s key carries the UTC date');

-- ===== Another group the same day: Duo, alice 1 of 1 = 100 passes bob (50) =====
select tests.freeze_time('2026-11-20 17:00:00+00');
select is(pg_temp.post('alice', 'p4', 'da', '2026-11-20 16:59:00+00'), 1, 'alice passes bob in Duo');
select is(pg_temp.ot('bob'), 'Crew:Alice:2026-11-20,Duo:Alice:2026-11-20',
  'a pass in another group the same day still writes, keyed with that group');

-- ===== Late, extra, waiting group, replay: no row =====
select pg_catalog.set_config('test.before', pg_temp.ot_count()::text, true);
select tests.freeze_time('2026-11-20 17:30:00+00');
select is(pg_temp.post('dave', 'p5', 'd', '2026-11-20 17:00:00+00'), 0,
  'a late check-in (taken 30 min earlier) passes nobody');
select is(pg_temp.ot_count()::text, current_setting('test.before'),
  'the late check-in that put dave on top writes no overtaken row');
select tests.freeze_time('2026-11-20 17:40:00+00');
select is(pg_temp.post('alice', 'p6', 'a1', '2026-11-20 17:39:00+00'), 0,
  'an extra (a1''s only row is already done today) passes nobody');
select tests.freeze_time('2026-11-20 17:45:00+00');
select is(pg_temp.post('frank', 'p7', 'f', '2026-11-20 17:44:00+00'), 0,
  'a post in a waiting group passes nobody');
select tests.freeze_time('2026-11-20 17:50:00+00');
select is(pg_temp.post('alice', 'p1', 'a1', '2026-11-20 11:59:00+00'), 0,
  'the idempotent replay passes nobody');
select is(pg_temp.ot_count()::text, current_setting('test.before'),
  'late, extra, waiting group and replay write no overtaken row');

-- ===== Ruling, overturn, freeze result: rank changes outside post_checkin write none =====
-- carol questions dave's late check-in; nobody votes: it doesn't count and dave drops to 0.
select tests.freeze_time('2026-11-20 18:00:00+00');
select tests.authenticate_as('carol');
select public.create_challenge(current_setting('test.p5')::uuid);
reset role;
select pg_catalog.set_config('test.ch', (select ch.id::text from public.challenges ch
  where ch.checkin_id = current_setting('test.p5')::uuid), true);
select private.close_vote(current_setting('test.ch')::uuid);
select is(
  (select ch.status from public.challenges ch where ch.id = current_setting('test.ch')::uuid)
  || '|' || pg_temp.ot_count()::text,
  'fake|' || current_setting('test.before'),
  'a Doesn''t count ruling that drops dave below everyone writes no overtaken row');

-- alice (admin) overturns it: dave is back on top.
select tests.freeze_time('2026-11-20 18:10:00+00');
select tests.authenticate_as('alice');
select public.overturn_ruling(current_setting('test.ch')::uuid);
reset role;
select is(
  (select r.rank from private.group_ranking(current_setting('test.crew')::uuid, '2026-11-16') r
   where r.user_id = tests.get_supabase_uid('dave'))::text || '|' || pg_temp.ot_count()::text,
  '1|' || current_setting('test.before'),
  'an overturn that puts dave back to #1 writes no overtaken row');

-- erin freezes her Saturday Yoga; alice approves: erin 1 of 1 = 100 moves past alice, bob, carol.
select tests.freeze_time('2026-11-20 18:20:00+00');
select tests.authenticate_as('erin');
select pg_catalog.set_config('test.fr', (select r.freeze_request_id::text from public.request_freeze(
  current_setting('test.e2')::uuid, 'sick',
  (select s.id from public.sessions s where s.commitment_id = current_setting('test.e2')::uuid), null) r), true);
select tests.freeze_time('2026-11-20 18:21:00+00');
select tests.authenticate_as('alice');
select public.cast_vote('freeze', current_setting('test.fr')::uuid, 'approve');
reset role;
select tests.freeze_time('2026-11-20 18:22:00+00');
select private.close_vote(current_setting('test.fr')::uuid);
select is(
  (select f.status from public.freeze_requests f where f.id = current_setting('test.fr')::uuid)
  || '|' || (select r.weekly_points from private.group_ranking(current_setting('test.crew')::uuid, '2026-11-16') r
             where r.user_id = tests.get_supabase_uid('erin'))::text
  || '|' || pg_temp.ot_count()::text,
  'approved|100|' || current_setting('test.before'),
  'an approved freeze that moves erin up writes no overtaken row');

-- ===== A locked week refuses =====
insert into public.group_weeks (group_id, week_start, lock_at, locked_at)
values (current_setting('test.crew')::uuid, '2026-11-16', '2026-11-26 00:00:00+00', '2026-11-20 18:30:00+00')
on conflict (group_id, week_start) do update set locked_at = excluded.locked_at;
select tests.freeze_time('2026-11-20 18:40:00+00');
select tests.authenticate_as('alice');
select throws_ok(
  format('select * from public.post_checkin(%L, %L, %L, null)',
    current_setting('test.p8'), current_setting('test.a3'), '2026-11-20 18:39:00+00'),
  'P0001', 'week_locked',
  'a week whose group_weeks.locked_at is set refuses before its lock_at'
);
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.checkins c where c.id = current_setting('test.p8')::uuid),
  0, 'the refused post wrote nothing');

select * from finish();
rollback;
