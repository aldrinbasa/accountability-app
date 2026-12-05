-- Vote, result and winner notifications (Story 6.6): private.vote_dropped_ballots (shape, RLS, no
-- grants); votes_to_cast from create_challenge (3 and 10 members, owner and challenger left out; a
-- group of two writes none) and request_freeze (every other member, day labels; a solo request
-- writes nothing); vote_results from close_vote (challenge: owner and challenger, a tie counts, a
-- lone challenger's vote doesn't count, a group of two only tells the owner; freeze: the requester,
-- approved and denied); a cancelled or withdrawn vote writes no result and keeps its votes_to_cast
-- rows; a leaver's dropped ballot puts their name in left_names (params and the feed payload);
-- weekly_winner from lock_week (co-winners, a single winner, none for a solo or unscored week,
-- idempotent re-lock); params never hold a caption or reason.
--
-- Cast (every zone UTC; memberships back-dated to 1 Oct; week Mon 16 Nov 2026, locks Thu 26 Nov):
--   "Trio": alice (admin), bob, carol. bob has Gym Mon Sat, Walk 2 times per week, task
--           "Grocery run" due Sat.
--   "Pair": dan (admin), eve. eve has Gym Mon Sat.
--   "Solo": frank, Gym Mon Sat.
--   "Ten":  t1 (admin) .. t10. t2 and t6 have Gym Mon Sat.
-- Week P = Mon 9 Nov (locks Thu 19 Nov 00:00): Run once a week for alice, bob, carol (Trio), dan,
-- eve (Pair) and frank (Solo); alice, bob, dan and frank each do it.
-- Plans, sessions and check-ins are written directly as the table owner; the routines that read the
-- clock get their search_path pointed at test_overrides.
begin;
set local timezone = 'UTC';
select plan(46);

select tests.create_supabase_user(u)
from pg_catalog.unnest(array['alice', 'bob', 'carol', 'dan', 'eve', 'frank',
  't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10']) u;

-- ===== Shape, RLS and grants =====
select columns_are('private', 'vote_dropped_ballots',
  array['id', 'challenge_id', 'freeze_request_id', 'user_id', 'display_name', 'dropped_at'],
  'vote_dropped_ballots has the story''s columns');
select ok(
  (select c.relrowsecurity from pg_catalog.pg_class c
   where c.oid = 'private.vote_dropped_ballots'::regclass)
  and not exists (select 1 from pg_catalog.pg_policies p
                  where p.schemaname = 'private' and p.tablename = 'vote_dropped_ballots'),
  'vote_dropped_ballots: RLS on, no policy'
);
select ok(
  not has_table_privilege('authenticated', 'private.vote_dropped_ballots', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
  and not has_table_privilege('anon', 'private.vote_dropped_ballots', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'),
  'vote_dropped_ballots: no grants to anon or authenticated'
);
select ok(
  (select pg_catalog.pg_get_constraintdef(c.oid) like '%num_nonnulls(challenge_id, freeze_request_id) = 1%'
   from pg_catalog.pg_constraint c where c.conname = 'vote_dropped_ballots_one_vote_check')
  and exists (select 1 from pg_catalog.pg_constraint c
              where c.conname = 'vote_dropped_ballots_challenge_user_key' and c.contype = 'u')
  and exists (select 1 from pg_catalog.pg_constraint c
              where c.conname = 'vote_dropped_ballots_freeze_user_key' and c.contype = 'u'),
  'vote_dropped_ballots: exactly one vote, unique per vote and user'
);

-- ===== Profiles and groups =====
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'UTC');
select tests.authenticate_as('dan');
select public.save_profile('Dan', 'UTC');
select tests.authenticate_as('eve');
select public.save_profile('Eve', 'UTC');
select tests.authenticate_as('frank');
select public.save_profile('Frank', 'UTC');

select tests.authenticate_as('alice');
select pg_catalog.set_config('test.trio', public.create_group('Trio')::text, true);
select pg_catalog.set_config('test.code', (select code from public.create_invite(current_setting('test.trio')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('carol');
select public.join_group(current_setting('test.code'));

select tests.authenticate_as('dan');
select pg_catalog.set_config('test.pair', public.create_group('Pair')::text, true);
select pg_catalog.set_config('test.code', (select code from public.create_invite(current_setting('test.pair')::uuid, false)), true);
select tests.authenticate_as('eve');
select public.join_group(current_setting('test.code'));

select tests.authenticate_as('frank');
select pg_catalog.set_config('test.solo', public.create_group('Solo')::text, true);

create function pg_temp.join_ten()
returns void
language plpgsql
as $$
declare
  v_code text;
begin
  perform tests.authenticate_as('t1');
  perform public.save_profile('T1', 'UTC');
  perform pg_catalog.set_config('test.ten', public.create_group('Ten')::text, true);
  select i.code into v_code from public.create_invite(current_setting('test.ten')::uuid, false) i;
  for i in 2 .. 10 loop
    perform tests.authenticate_as('t' || i);
    perform public.save_profile('T' || i, 'UTC');
    perform public.join_group(v_code);
  end loop;
end;
$$;
select pg_temp.join_ten();

reset role;
update public.memberships set joined_at = '2026-10-01 00:00:00+00';

alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function public.create_challenge(uuid) set search_path = test_overrides, pg_catalog;
alter function public.cast_vote(text, uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.close_vote(uuid) set search_path = test_overrides, pg_catalog;
alter function public.request_freeze(uuid, text, uuid, date) set search_path = test_overrides, pg_catalog;
alter function private.end_membership(uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.lock_week(uuid, date) set search_path = test_overrides, pg_catalog;
alter function public.add_task(uuid, text, uuid, text, text, date) set search_path = test_overrides, pg_catalog;
alter function private.badge_criteria_met(uuid, date) set search_path = test_overrides, pg_catalog;
alter function private.tick_step_1_sessions() set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;
alter function private.checkin_challenge_until(uuid, timestamptz) set search_path = test_overrides, pg_catalog;
alter function private.current_streak(uuid) set search_path = test_overrides, pg_catalog;

select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));

-- A commitment with one version from p_from (fixed days when p_days is set, else times per week
-- with p_target), written directly.
create function pg_temp.add_plan(p_user text, p_group text, p_preset text, p_days smallint[],
                                 p_target smallint, p_from date)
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

-- A check-in (setting name p_id) written directly on a session, taken and received at p_at, with a
-- caption (never copied into a notification).
create function pg_temp.checkin(p_id text, p_commitment text, p_slot integer, p_at timestamptz)
returns void
language plpgsql
as $$
begin
  perform pg_catalog.set_config('test.' || p_id, pg_catalog.gen_random_uuid()::text, true);
  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at,
     is_late, caption)
  select current_setting('test.' || p_id)::uuid, c.group_id, c.user_id, c.id,
         pg_temp.sid(p_commitment, p_slot), p_at, p_at, p_at, false, 'secret caption'
  from public.commitments c
  where c.id = current_setting('test.' || p_commitment)::uuid;
end;
$$;

-- The membership id of a user in a group (setting name).
create function pg_temp.mid(p_user text, p_group text)
returns uuid
language sql
as $$
  select m.id from public.memberships m
  where m.group_id = current_setting('test.' || p_group)::uuid
    and m.user_id = tests.get_supabase_uid(p_user)
    and m.ended_at is null;
$$;

-- The notifications of a type on a target (setting name), by recipient name: name, or with p_detail
-- name:role:outcome:counts:doesnt:left names.
create function pg_temp.notes(p_type text, p_target text, p_detail boolean default false)
returns text
language sql
as $$
  select coalesce(pg_catalog.string_agg(
    p.display_name || case when p_detail then
      ':' || coalesce(n.params ->> 'role', '-') || ':' || coalesce(n.params ->> 'outcome', '-')
      || ':' || coalesce(n.params ->> 'counts_votes', '-') || ':' || coalesce(n.params ->> 'doesnt_votes', '-')
      || ':' || coalesce((select pg_catalog.string_agg(x, ',') from pg_catalog.jsonb_array_elements_text(n.params -> 'left_names') x), '')
    else '' end,
    ',' order by p.display_name), '')
  from public.notifications n
  join public.profiles p on p.id = n.user_id
  where n.type = p_type
    and n.target_id = current_setting('test.' || p_target)::uuid;
$$;

-- The challenge id of a check-in (setting name), stored as a setting too (ch_<checkin>).
create function pg_temp.ch(p_checkin text)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  select ch.id into v_id from public.challenges ch
  where ch.checkin_id = current_setting('test.' || p_checkin)::uuid;
  perform pg_catalog.set_config('test.ch_' || p_checkin, v_id::text, true);
  return v_id;
end;
$$;

grant execute on function pg_temp.sid(text, integer) to authenticated;

select pg_catalog.set_config('test.gym', pg_temp.add_plan('bob', 'trio', 'gym', array[1, 6]::smallint[], null, '2026-11-16')::text, true);
select pg_catalog.set_config('test.walk', pg_temp.add_plan('bob', 'trio', 'walk', null, 2::smallint, '2026-11-16')::text, true);
select pg_catalog.set_config('test.egym', pg_temp.add_plan('eve', 'pair', 'gym', array[1, 6]::smallint[], null, '2026-11-16')::text, true);
select pg_catalog.set_config('test.fgym', pg_temp.add_plan('frank', 'solo', 'gym', array[1, 6]::smallint[], null, '2026-11-16')::text, true);
select pg_catalog.set_config('test.t2gym', pg_temp.add_plan('t2', 'ten', 'gym', array[1, 6]::smallint[], null, '2026-11-16')::text, true);
select pg_catalog.set_config('test.t6gym', pg_temp.add_plan('t6', 'ten', 'gym', array[1, 6]::smallint[], null, '2026-11-16')::text, true);

select tests.freeze_time('2026-11-16 00:30:00+00');
select private.tick_step_1_sessions();

select tests.authenticate_as('bob');
select pg_catalog.set_config('test.task', (select t.commitment_id from public.add_task(
  current_setting('test.trio')::uuid, p_preset_key => 'gym', p_name => 'Grocery run',
  p_deadline => '2026-11-21') t)::text, true);
reset role;

select pg_temp.checkin('c1', 'gym', 1, '2026-11-16 07:00:00+00');
select pg_temp.checkin('c2', 'walk', 1, '2026-11-16 07:30:00+00');
select pg_temp.checkin('e1', 'egym', 1, '2026-11-16 07:00:00+00');
select pg_temp.checkin('k1', 't2gym', 1, '2026-11-16 07:00:00+00');
select pg_temp.checkin('k2', 't6gym', 1, '2026-11-16 07:00:00+00');

-- ===== Trio challenge: carol questions bob's Gym; alice votes Counts (a tie counts) =====
select tests.freeze_time('2026-11-16 08:00:00+00');
select tests.authenticate_as('carol');
select public.create_challenge(current_setting('test.c1')::uuid);
reset role;
select pg_temp.ch('c1');
select is(pg_temp.notes('votes_to_cast', 'ch_c1'), 'Alice',
  '3 members: votes_to_cast goes to the one other member, not the owner or the challenger');
select is(
  (select n.group_id::text || '|' || n.target_kind || '|' || n.dedupe_key || '|' || n.push_status
          || '|' || (n.params ->> 'group_name') || '|' || (n.params ->> 'challenger_name')
          || '|' || (n.params ->> 'owner_name') || '|' || (n.params ->> 'activity_name')
   from public.notifications n
   where n.type = 'votes_to_cast' and n.target_id = pg_temp.ch('c1')),
  current_setting('test.trio') || '|challenge|votes:challenge:' || current_setting('test.ch_c1')
  || ':' || tests.get_supabase_uid('alice') || '|pending|Trio|Carol|Bob|Gym',
  'the vote row: group, challenge target, recipient-named dedupe key, pending push, names and activity'
);

select tests.freeze_time('2026-11-16 08:01:00+00');
select tests.authenticate_as('alice');
select public.cast_vote('challenge', current_setting('test.ch_c1')::uuid, 'real');
select tests.freeze_time('2026-11-16 08:01:10+00');
reset role;
select is(pg_temp.notes('vote_results', 'c1'), '', 'no result while the vote is open');
select private.close_vote(current_setting('test.ch_c1')::uuid);
select is(pg_temp.notes('vote_results', 'c1', true),
  'Bob:owner:counts:1:1:,Carol:challenger:counts:1:1:',
  'a tie counts: the owner and the challenger hear it, counts = real, doesn''t = fake (with the challenger''s)');
select is(
  (select pg_catalog.string_agg(n.target_kind || '|' || n.dedupe_key || '|' || (n.params ->> 'owner_name')
     || '|' || (n.params ->> 'activity_name') || '|' || (n.params ->> 'group_name')
     || '|' || (n.params -> 'left_names')::text, ',' order by n.dedupe_key)
   from public.notifications n where n.type = 'vote_results' and n.target_id = current_setting('test.c1')::uuid),
  (select pg_catalog.string_agg('checkin|result:' || current_setting('test.ch_c1') || ':' || u
     || '|Bob|Gym|Trio|[]', ',' order by 'result:' || current_setting('test.ch_c1') || ':' || u)
   from (values (tests.get_supabase_uid('bob')::text), (tests.get_supabase_uid('carol')::text)) v(u)),
  'result rows target the check-in, dedupe per recipient, owner name, activity, group, empty left_names'
);
select private.close_vote(current_setting('test.ch_c1')::uuid);
select is((select pg_catalog.count(*)::integer from public.notifications n where n.type = 'vote_results'
           and n.target_id = current_setting('test.c1')::uuid), 2,
  'closing again writes nothing more');

-- ===== Lone challenger: nobody votes, it doesn't count =====
select tests.freeze_time('2026-11-16 08:10:00+00');
select tests.authenticate_as('carol');
select public.create_challenge(current_setting('test.c2')::uuid);
reset role;
select pg_temp.ch('c2');
select private.close_vote(current_setting('test.ch_c2')::uuid);
select is(pg_temp.notes('vote_results', 'c2', true),
  'Bob:owner:doesnt_count:0:1:,Carol:challenger:doesnt_count:0:1:',
  'a lone challenger: doesn''t count, 0 counts, 1 doesn''t, to the owner and the challenger');
select is(
  (select n.params ->> 'activity_name' from public.notifications n
   where n.type = 'votes_to_cast' and n.target_id = current_setting('test.ch_c2')::uuid),
  'Walk', 'a habit''s vote row names the activity');

-- ===== Pair: ruled at once =====
select tests.freeze_time('2026-11-16 08:00:00+00');
select tests.authenticate_as('dan');
select public.create_challenge(current_setting('test.e1')::uuid);
reset role;
select pg_temp.ch('e1');
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.type = 'votes_to_cast' and n.group_id = current_setting('test.pair')::uuid),
  0, '2 members: no vote rows');
select is(pg_temp.notes('vote_results', 'e1', true), 'Eve:owner:doesnt_count:0:1:',
  '2 members: one result, to the owner only (the challenger ruled it)');

-- A freeze in a group of two: the other member votes, the requester hears the outcome.
select tests.freeze_time('2026-11-16 08:20:00+00');
select tests.authenticate_as('eve');
select pg_catalog.set_config('test.rp', (select r.freeze_request_id from public.request_freeze(
  current_setting('test.egym')::uuid, 'sick', pg_temp.sid('egym', 6), null) r)::text, true);
reset role;
select is(
  pg_temp.notes('votes_to_cast', 'rp')
  || '|' || (select pg_catalog.count(*) from public.notifications n
             where n.target_id = current_setting('test.rp')::uuid),
  'Dan|1', '2 members: the freeze asks the other member, exactly one row');
select tests.freeze_time('2026-11-16 08:21:00+00');
select tests.authenticate_as('dan');
select public.cast_vote('freeze', current_setting('test.rp')::uuid, 'deny');
select tests.freeze_time('2026-11-16 08:21:10+00');
reset role;
select private.close_vote(current_setting('test.rp')::uuid);
select is(
  pg_temp.notes('vote_results', 'rp', true)
  || '|' || (select pg_catalog.count(*) from public.notifications n
             where n.type = 'vote_results' and n.target_id = current_setting('test.rp')::uuid),
  'Eve:-:denied:-:-:|1', '2 members: exactly one result, to the requester (denied)');

-- ===== Ten: 8 voters; a voter leaves; a cancelled vote =====
select tests.freeze_time('2026-11-16 08:00:00+00');
select tests.authenticate_as('t1');
select public.create_challenge(current_setting('test.k1')::uuid);
reset role;
select pg_temp.ch('k1');
select is(pg_temp.notes('votes_to_cast', 'ch_k1'), 'T10,T3,T4,T5,T6,T7,T8,T9',
  '10 members: votes_to_cast to the 8 others, not the owner (T2) or the challenger (T1)');

select tests.freeze_time('2026-11-16 08:01:00+00');
select tests.authenticate_as('t3');
select public.cast_vote('challenge', current_setting('test.ch_k1')::uuid, 'real');
select tests.freeze_time('2026-11-16 08:02:00+00');
reset role;
select private.end_membership(pg_temp.mid('t3', 'ten'), 'left');
select is(
  (select d.display_name || '|' || (d.challenge_id = current_setting('test.ch_k1')::uuid)::text
          || '|' || (d.freeze_request_id is null)::text || '|' || d.dropped_at
   from private.vote_dropped_ballots d where d.user_id = tests.get_supabase_uid('t3')),
  'T3|true|true|2026-11-16 08:02:00+00',
  'the leaver''s dropped ballot is remembered with their name and the time'
);
select is((select ch.status from public.challenges ch where ch.id = current_setting('test.ch_k1')::uuid),
  'open', 'the vote stays open (7 voters left)');

-- A challenge whose owner leaves is cancelled: no result, its vote rows stay.
select tests.freeze_time('2026-11-16 08:03:00+00');
select tests.authenticate_as('t5');
select public.create_challenge(current_setting('test.k2')::uuid);
reset role;
select pg_temp.ch('k2');
select is(pg_temp.notes('votes_to_cast', 'ch_k2'), 'T1,T10,T2,T4,T7,T8,T9',
  'members current at opened_at only (T3 left), not the owner (T6) or challenger (T5)');
select tests.freeze_time('2026-11-16 08:04:00+00');
select private.end_membership(pg_temp.mid('t6', 'ten'), 'left');
select private.close_vote(current_setting('test.ch_k2')::uuid);
select is(
  (select ch.status from public.challenges ch where ch.id = current_setting('test.ch_k2')::uuid)
  || '|' || pg_temp.notes('vote_results', 'k2')
  || '|' || (select pg_catalog.count(*) from public.notifications n
             where n.type = 'votes_to_cast' and n.target_id = current_setting('test.ch_k2')::uuid),
  'cancelled||7', 'a cancelled challenge: no result row, its 7 vote rows stay');

select tests.freeze_time('2026-11-16 08:05:00+00');
select private.close_vote(current_setting('test.ch_k1')::uuid);
select is(pg_temp.notes('vote_results', 'k1', true),
  'T1:challenger:doesnt_count:0:1:T3,T2:owner:doesnt_count:0:1:T3',
  'the leaver''s name is in left_names of both results (their ballot no longer counts)');
select is(
  (select (e.payload -> 'left_names')::text from public.feed_events e
   where e.kind = 'ruling' and e.payload ->> 'challenge_id' = current_setting('test.ch_k1')),
  '["T3"]', 'the ruling feed event carries left_names');
select is(
  (select pg_catalog.string_agg((e.payload -> 'left_names')::text, ',') from public.feed_events e
   where e.kind = 'ruling' and e.payload ->> 'challenge_id' = current_setting('test.ch_c1')),
  '[]', 'a ruling without a leaver carries an empty left_names');

-- A freeze voter leaves too.
select tests.freeze_time('2026-11-16 08:06:00+00');
select tests.authenticate_as('t2');
select pg_catalog.set_config('test.rk', (select r.freeze_request_id from public.request_freeze(
  current_setting('test.t2gym')::uuid, 'knee', pg_temp.sid('t2gym', 6), null) r)::text, true);
reset role;
select is(pg_temp.notes('votes_to_cast', 'rk'), 'T1,T10,T4,T5,T7,T8,T9',
  'a freeze: votes_to_cast to every other current member');
select tests.freeze_time('2026-11-16 08:07:00+00');
select tests.authenticate_as('t4');
select public.cast_vote('freeze', current_setting('test.rk')::uuid, 'approve');
select tests.freeze_time('2026-11-16 08:08:00+00');
reset role;
select private.end_membership(pg_temp.mid('t4', 'ten'), 'removed');
select tests.freeze_time('2026-11-16 08:09:00+00');
select private.close_vote(current_setting('test.rk')::uuid);
select is(
  pg_temp.notes('vote_results', 'rk', true)
  || '|' || (select (e.payload -> 'left_names')::text from public.feed_events e
             where e.kind = 'freeze_result' and e.payload ->> 'freeze_request_id' = current_setting('test.rk')),
  'T2:-:approved:-:-:T4|["T4"]',
  'a removed voter reads as left: left_names in the requester''s result and the freeze_result event');

-- Two voters leave at different times (T8, then T7), a member with no ballot leaves (T9): the
-- names come in drop order, the member without a ballot is left out.
select tests.freeze_time('2026-11-16 10:00:00+00');
select pg_catalog.set_config('test.k3', pg_catalog.gen_random_uuid()::text, true);
insert into public.checkins
  (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
select current_setting('test.k3')::uuid, c.group_id, c.user_id, c.id, null,
       '2026-11-16 09:59:00+00', '2026-11-16 09:59:00+00', '2026-11-16 09:59:00+00', false
from public.commitments c where c.id = current_setting('test.t2gym')::uuid;
select tests.authenticate_as('t1');
select public.create_challenge(current_setting('test.k3')::uuid);
reset role;
select pg_temp.ch('k3');
select tests.freeze_time('2026-11-16 10:01:00+00');
select tests.authenticate_as('t8');
select public.cast_vote('challenge', current_setting('test.ch_k3')::uuid, 'real');
select tests.freeze_time('2026-11-16 10:02:00+00');
select tests.authenticate_as('t7');
select public.cast_vote('challenge', current_setting('test.ch_k3')::uuid, 'fake');
reset role;
select tests.freeze_time('2026-11-16 10:03:00+00');
select private.end_membership(pg_temp.mid('t8', 'ten'), 'left');
select tests.freeze_time('2026-11-16 10:04:00+00');
select private.end_membership(pg_temp.mid('t7', 'ten'), 'left');
select tests.freeze_time('2026-11-16 10:05:00+00');
select private.end_membership(pg_temp.mid('t9', 'ten'), 'left');
select tests.freeze_time('2026-11-16 10:06:00+00');
select private.close_vote(current_setting('test.ch_k3')::uuid);
select is(
  (select pg_catalog.string_agg((n.params -> 'left_names')::text, ';' order by n.params ->> 'role')
   from public.notifications n
   where n.type = 'vote_results' and n.target_id = current_setting('test.k3')::uuid),
  '["T8", "T7"];["T8", "T7"]',
  'two leavers in drop order (not by name) in both results; the member without a ballot is not named');
select is(
  (select (e.payload -> 'left_names')::text from public.feed_events e
   where e.kind = 'ruling' and e.payload ->> 'challenge_id' = current_setting('test.ch_k3')),
  '["T8", "T7"]', 'the ruling feed event names the same leavers in the same order');

-- ===== Trio freezes: recipients, day labels, both outcomes, a withdrawn request =====
-- carol has "Votes" off (Story 6.8 prefs through the real producer; Epic 6 retro F5).
select tests.authenticate_as('carol');
select public.set_notification_pref('votes_to_cast', false);
reset role;
select tests.freeze_time('2026-11-16 09:00:00+00');
select tests.authenticate_as('bob');
select pg_catalog.set_config('test.r1', (select r.freeze_request_id from public.request_freeze(
  current_setting('test.gym')::uuid, 'flu, in bed', pg_temp.sid('gym', 6), null) r)::text, true);
select pg_catalog.set_config('test.r2', (select r.freeze_request_id from public.request_freeze(
  current_setting('test.walk')::uuid, 'flu, in bed', null, '2026-11-16') r)::text, true);
select pg_catalog.set_config('test.r3', (select r.freeze_request_id from public.request_freeze(
  current_setting('test.task')::uuid, 'flu, in bed', pg_temp.sid('task', 0), null) r)::text, true);
reset role;
select is(pg_temp.notes('votes_to_cast', 'r1') || '|' || pg_temp.notes('votes_to_cast', 'r2')
          || '|' || pg_temp.notes('votes_to_cast', 'r3'),
  'Alice,Carol|Alice,Carol|Alice,Carol', 'each freeze asks both other members');
select is(
  (select pg_catalog.string_agg(n.target_kind || ':' || (n.params ->> 'requester_name') || ':'
     || (n.params ->> 'activity_name') || ':' || coalesce(n.params ->> 'day_label', 'null') || ':'
     || pg_catalog.jsonb_typeof(n.params -> 'day_label'), ',' order by n.created_at, n.target_id)
   from public.notifications n
   where n.type = 'votes_to_cast' and n.user_id = tests.get_supabase_uid('alice')
     and n.target_kind = 'freeze'
     and n.target_id = current_setting('test.r1')::uuid)
  || '|' || (select (n.params ->> 'activity_name') || ':' || pg_catalog.jsonb_typeof(n.params -> 'day_label')
             from public.notifications n
             where n.type = 'votes_to_cast' and n.user_id = tests.get_supabase_uid('alice')
               and n.target_id = current_setting('test.r2')::uuid)
  || '|' || (select (n.params ->> 'activity_name') || ':' || (n.params ->> 'day_label')
             from public.notifications n
             where n.type = 'votes_to_cast' and n.user_id = tests.get_supabase_uid('alice')
               and n.target_id = current_setting('test.r3')::uuid),
  'freeze:Bob:Gym:Sat:string|Walk:null|Grocery run:Sat',
  'day labels: a fixed day "Sat", times per week null, a task its deadline and its own name'
);
select is(
  (select n.dedupe_key from public.notifications n
   where n.type = 'votes_to_cast' and n.user_id = tests.get_supabase_uid('carol')
     and n.target_id = current_setting('test.r1')::uuid),
  'votes:freeze:' || current_setting('test.r1') || ':' || tests.get_supabase_uid('carol'),
  'a freeze vote row''s dedupe key names the request and the recipient');
select is(
  (select pg_catalog.string_agg(p.display_name || ':' || n.push_wanted::text || ':' || coalesce(n.push_status, '-'),
     ',' order by p.display_name)
   from public.notifications n join public.profiles p on p.id = n.user_id
   where n.type = 'votes_to_cast' and n.target_id = current_setting('test.r1')::uuid),
  'Alice:true:pending,Carol:false:-',
  'request_freeze with "Votes" off: carol''s row is written unwanted, alice''s pending');

-- bob has "Vote results" off before the requests close.
select tests.authenticate_as('bob');
select public.set_notification_pref('vote_results', false);
reset role;

select tests.freeze_time('2026-11-16 09:01:00+00');
select tests.authenticate_as('alice');
select public.cast_vote('freeze', current_setting('test.r1')::uuid, 'approve');
select public.cast_vote('freeze', current_setting('test.r2')::uuid, 'deny');
select tests.authenticate_as('carol');
select public.cast_vote('freeze', current_setting('test.r1')::uuid, 'deny');
select public.cast_vote('freeze', current_setting('test.r2')::uuid, 'deny');
select tests.freeze_time('2026-11-16 09:01:10+00');
reset role;
select private.close_vote(current_setting('test.r1')::uuid);
select private.close_vote(current_setting('test.r2')::uuid);
select is(pg_temp.notes('vote_results', 'r1', true) || '|' || pg_temp.notes('vote_results', 'r2', true),
  'Bob:-:approved:-:-:|Bob:-:denied:-:-:',
  'freeze results go to the requester only: approved (a tie) and denied');
select is(
  (select n.target_kind || '|' || n.dedupe_key || '|' || (n.params ->> 'activity_name') || '|'
          || (n.params ->> 'group_name')
   from public.notifications n where n.type = 'vote_results' and n.target_id = current_setting('test.r1')::uuid),
  'freeze|result:' || current_setting('test.r1') || ':' || tests.get_supabase_uid('bob') || '|Gym|Trio',
  'a freeze result targets the request, dedupes per recipient, names the activity and group');
select is(
  (select pg_catalog.string_agg(n.push_wanted::text || ':' || coalesce(n.push_status, '-'), ',')
   from public.notifications n
   where n.type = 'vote_results' and n.target_id in (current_setting('test.r1')::uuid, current_setting('test.r2')::uuid)),
  'false:-,false:-',
  'close_vote with "Vote results" off: both result rows are written unwanted (no push status)');

-- Withdrawn (as a check-in on the session does): no result.
update public.freeze_requests set status = 'withdrawn', closed_at = '2026-11-16 09:02:00+00'
where id = current_setting('test.r3')::uuid;
select private.close_vote(current_setting('test.r3')::uuid);
select is(pg_temp.notes('vote_results', 'r3') || '|' || pg_temp.notes('votes_to_cast', 'r3'),
  '|Alice,Carol', 'a withdrawn freeze: no result row, its vote rows stay');

-- ===== Solo freeze: approved at once, nothing queued =====
select tests.authenticate_as('frank');
select is(
  (select r.status from public.request_freeze(
     current_setting('test.fgym')::uuid, 'away', pg_temp.sid('fgym', 6), null) r),
  'approved', 'a solo freeze is approved at once');
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.user_id = tests.get_supabase_uid('frank')),
  0, 'a solo freeze writes no notification at all');

-- ===== Weekly winner (week P) =====
select pg_catalog.set_config('test.pa', pg_temp.add_plan('alice', 'trio', 'run', null, 1::smallint, '2026-11-09')::text, true);
select pg_catalog.set_config('test.pb', pg_temp.add_plan('bob', 'trio', 'run', null, 1::smallint, '2026-11-09')::text, true);
select pg_catalog.set_config('test.pc', pg_temp.add_plan('carol', 'trio', 'run', null, 1::smallint, '2026-11-09')::text, true);
select pg_catalog.set_config('test.pd', pg_temp.add_plan('dan', 'pair', 'run', null, 1::smallint, '2026-11-09')::text, true);
select pg_catalog.set_config('test.pe', pg_temp.add_plan('eve', 'pair', 'run', null, 1::smallint, '2026-11-09')::text, true);
select pg_catalog.set_config('test.pf', pg_temp.add_plan('frank', 'solo', 'run', null, 1::smallint, '2026-11-09')::text, true);

-- One whole-week P session per Run plan; the listed ones get a counted check-in.
insert into public.sessions
  (group_id, membership_id, user_id, commitment_id, week_start, slot, starts_at, ends_at)
select c.group_id, c.membership_id, c.user_id, c.id, '2026-11-09', 1::smallint,
       '2026-11-09 00:00:00+00', '2026-11-16 00:00:00+00'
from public.commitments c
where c.id in (current_setting('test.pa')::uuid, current_setting('test.pb')::uuid,
               current_setting('test.pc')::uuid, current_setting('test.pd')::uuid,
               current_setting('test.pe')::uuid, current_setting('test.pf')::uuid);
insert into public.checkins
  (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
select pg_catalog.gen_random_uuid(), s.group_id, s.user_id, s.commitment_id, s.id,
       '2026-11-10 07:00:00+00', '2026-11-10 07:00:00+00', '2026-11-10 07:00:00+00', false
from public.sessions s
where s.week_start = '2026-11-09'
  and s.commitment_id in (current_setting('test.pa')::uuid, current_setting('test.pb')::uuid,
                          current_setting('test.pd')::uuid, current_setting('test.pf')::uuid);

select private.ensure_group_week(current_setting('test.' || g)::uuid, '2026-11-09')
from pg_catalog.unnest(array['trio', 'pair', 'solo', 'ten']) g;

-- eve has "Weekly winner" off before the lock.
select tests.authenticate_as('eve');
select public.set_notification_pref('weekly_winner', false);
reset role;

select tests.freeze_time('2026-11-19 00:00:01+00');
select is(
  (select pg_catalog.string_agg(private.lock_week(current_setting('test.' || g)::uuid, '2026-11-09')::text, ',' order by o)
   from pg_catalog.unnest(array['trio', 'pair', 'solo', 'ten']) with ordinality as x(g, o)),
  'true,true,true,true', 'week P locks in every group');

create function pg_temp.winners(p_group text)
returns text
language sql
as $$
  select coalesce(pg_catalog.string_agg(p.display_name || ':' || (n.params ->> 'winner_count'), ','
                  order by p.display_name), '')
  from public.notifications n
  join public.profiles p on p.id = n.user_id
  where n.type = 'weekly_winner'
    and n.group_id = current_setting('test.' || p_group)::uuid;
$$;

select is(pg_temp.winners('trio'), 'Alice:2,Bob:2,Carol:2',
  'co-winners: every member current at the lock hears it (winners too), winner_count 2');
select is(pg_temp.winners('pair'), 'Dan:1,Eve:1', 'a single winner: winner_count 1');
select is(pg_temp.winners('solo') || '|' || pg_temp.winners('ten'), '|',
  'a solo week and an unscored week write no winner row');
select is(
  (select n.target_kind || '|' || coalesce(n.target_id::text, 'null') || '|' || n.week_start || '|'
          || n.dedupe_key || '|' || (n.params ->> 'group_name')
   from public.notifications n
   where n.type = 'weekly_winner' and n.user_id = tests.get_supabase_uid('eve')),
  'week|null|2026-11-09|winner:' || current_setting('test.pair') || ':2026-11-09:'
  || tests.get_supabase_uid('eve') || '|Pair',
  'the winner row targets the week, dedupes per group, week and recipient, names the group');
select is(
  (select pg_catalog.string_agg(p.display_name || ':' || n.push_wanted::text || ':' || coalesce(n.push_status, '-'),
     ',' order by p.display_name)
   from public.notifications n join public.profiles p on p.id = n.user_id
   where n.type = 'weekly_winner' and n.group_id = current_setting('test.pair')::uuid),
  'Dan:true:pending,Eve:false:-',
  'lock_week with "Weekly winner" off: eve''s row is written unwanted, dan''s pending');

select tests.freeze_time('2026-11-19 00:05:00+00');
select is(
  private.lock_week(current_setting('test.trio')::uuid, '2026-11-09')::text || '|'
  || (select pg_catalog.count(*) from public.notifications n where n.type = 'weekly_winner'),
  'false|5', 're-lock: returns false and writes no second row');

-- ===== Never a caption or reason =====
select is(
  (select pg_catalog.count(*)::integer from public.notifications n
   where n.params ?| array['caption', 'photo_path', 'url', 'reason']
      or n.params::text like '%secret caption%'
      or n.params::text like '%flu, in bed%'
      or n.params::text like '%knee%'
      or n.params::text like '%sick%'
      or n.params::text like '%away%'),
  0, 'no notification params hold a caption, photo, URL or freeze reason');

select * from finish();
rollback;
