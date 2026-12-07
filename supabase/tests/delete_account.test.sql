-- Delete my account (Story 7.2): public.delete_account() ends every current membership through
-- private.end_membership (admin handover to the longest-standing member, the last member's group
-- deleted with its photos queued, a pair's remaining freeze approved), deletes the caller's rows
-- (check-ins, ballots, freeze requests, commitments with versions and sessions, reminders,
-- notifications, prefs, push subscriptions, feed events they acted in, the profile), keeps the
-- challenges they opened with challenger_id null, anonymizes locked rows without changing their
-- numbers, queues both photo renditions, held uploads, avatars and one auth_user row; the claim
-- hands out the auth_user row only after the user's object rows are done; Storage reads of the
-- photos are refused at once; a second call is a no-op; save_profile raises account_deleting;
-- the Board and winner card show the anonymized locked rows; shape and grants (AD-15, AD-16).
--
-- Cast (every zone UTC; week W = Mon 16 Nov 2026, the locked week P = Mon 9 Nov):
--   "Trio":  alice (admin, joined 1 Oct), bob (2 Oct), carol (3 Oct). alice, bob and carol have
--            Gym every day. Check-ins a1 (alice), b1 (bob), c1 (carol), Mon 07:00.
--            08:00 alice challenges c1 (ch0, bob votes, closed); 09:00 alice challenges b1 (ch1,
--            open) and bob challenges a1 (ch2, open). Week P is locked with alice the winner.
--   "Pair":  dan (admin), eve. dan has Walk every day; at 11:00 he asks to freeze Monday.
--   "Solo":  frank alone, Gym every day, check-in f1.
begin;
set local timezone = 'UTC';
select plan(73);

select tests.create_supabase_user(u)
from pg_catalog.unnest(array['alice', 'bob', 'carol', 'dan', 'eve', 'frank', 'gus', 'hal']) u;

-- ===== Shape and grants =====
select has_function('public', 'delete_account', array[]::text[], 'public.delete_account() exists');
select function_returns('public', 'delete_account', array[]::text[], 'void', 'delete_account returns void');
select ok(
  (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_catalog.pg_proc p
   where p.oid = 'public.delete_account()'::regprocedure),
  'delete_account is security definer with an empty search_path'
);
select ok(has_function_privilege('authenticated', 'public.delete_account()', 'EXECUTE'),
  'authenticated can execute delete_account');
select ok(
  not has_function_privilege('anon', 'public.delete_account()', 'EXECUTE')
  and not has_function_privilege('public', 'public.delete_account()', 'EXECUTE'),
  'anon and PUBLIC cannot execute delete_account'
);
select ok(
  not has_function_privilege('authenticated', 'private.claim_storage_deletions(integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.claim_storage_deletions(integer)', 'EXECUTE'),
  'the re-created claim stays closed to clients'
);
select columns_are('private', 'storage_deletions',
  array['id', 'bucket', 'path', 'reason', 'queued_at', 'done_at', 'attempts', 'last_error',
        'next_attempt_at', 'kind', 'user_id'],
  'storage_deletions gains kind and user_id');
select col_default_is('private', 'storage_deletions', 'kind', 'object', 'kind defaults to object');
select throws_ok(
  $$ insert into private.storage_deletions (bucket, path, reason, kind) values ('auth', 'x', 'account_deleted', 'auth_user') $$,
  '23514', null, 'an auth_user row must name its user'
);
select ok(
  (select bool_and(not a.attnotnull) from pg_catalog.pg_attribute a
   where (a.attrelid, a.attname) in (('public.memberships'::regclass, 'user_id'),
                                     ('public.challenges'::regclass, 'challenger_id'),
                                     ('public.feed_events'::regclass, 'actor_id'),
                                     ('public.overturns'::regclass, 'admin_id'),
                                     ('public.group_activities'::regclass, 'created_by'),
                                     ('public.group_goals'::regclass, 'created_by'),
                                     ('public.week_commitment_results'::regclass, 'commitment_id'))),
  'the anonymized references are nullable'
);
select ok(
  (select pg_catalog.count(*) = 7 from pg_catalog.pg_constraint c
   where c.contype = 'f' and c.confdeltype = 'n'
     and c.conname in ('memberships_user_id_fkey', 'challenges_challenger_id_fkey',
                       'feed_events_actor_id_fkey', 'overturns_admin_id_fkey',
                       'group_activities_created_by_fkey', 'group_goals_created_by_fkey',
                       'week_commitment_results_commitment_id_fkey')),
  'and their foreign keys are on delete set null'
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

-- ===== Frozen clock and helpers (as the table owner) =====
reset role;
update public.memberships m set joined_at = case p.display_name
    when 'Alice' then '2026-10-01 00:00:00+00'::timestamptz
    when 'Bob' then '2026-10-02 00:00:00+00'::timestamptz
    when 'Carol' then '2026-10-03 00:00:00+00'::timestamptz
    else '2026-10-01 00:00:00+00'::timestamptz end
from public.profiles p
where p.id = m.user_id;

alter function private.end_membership(uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function public.create_challenge(uuid) set search_path = test_overrides, pg_catalog;
alter function public.request_freeze(uuid, text, uuid, date) set search_path = test_overrides, pg_catalog;
alter function public.cast_vote(text, uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.close_vote(uuid) set search_path = test_overrides, pg_catalog;
alter function private.tick_step_1_sessions() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_3_close_votes() set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;
alter function private.checkin_challenge_until(uuid, timestamptz) set search_path = test_overrides, pg_catalog;
alter function private.current_streak(uuid) set search_path = test_overrides, pg_catalog;
alter function public.get_board(uuid, date) set search_path = test_overrides, pg_catalog;

select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));

-- A Gym-or-Walk commitment every day from week W, written directly. p_group is a setting name.
create function pg_temp.add_plan(p_user text, p_group text, p_preset text)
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
  values (v_group, v_membership, v_uid, 'commitment', v_activity, 'fixed_days')
  returning id into v_id;
  insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days, target)
  values (v_id, v_group, '2026-11-09', array[1, 2, 3, 4, 5, 6, 7]::smallint[], null);
  return v_id;
end;
$$;

-- A check-in (setting name p_id) on Mon 16 Nov 07:00 completing slot 1, plus both renditions in
-- Storage owned by the poster.
create function pg_temp.checkin(p_id text, p_commitment text)
returns void
language plpgsql
as $$
declare
  v_c public.commitments;
begin
  select c.* into v_c from public.commitments c where c.id = current_setting('test.' || p_commitment)::uuid;
  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
  values (current_setting('test.' || p_id)::uuid, v_c.group_id, v_c.user_id, v_c.id,
          (select s.id from public.sessions s
           where s.commitment_id = v_c.id and s.week_start = '2026-11-16' and s.slot = 1),
          '2026-11-16 07:00:00+00', '2026-11-16 07:00:00+00', '2026-11-16 07:00:00+00', false);
  insert into storage.objects (bucket_id, name, owner_id)
  select 'checkins', v_c.group_id || '/' || current_setting('test.' || p_id) || '/' || r || '.webp',
         v_c.user_id::text
  from pg_catalog.unnest(array['1080', '360']) r;
end;
$$;

-- The photo path of a check-in (setting name) and rendition.
create function pg_temp.photo(p_id text, p_rendition text)
returns text
language sql
security definer
as $$
  select c.group_id || '/' || c.id || '/' || p_rendition || '.webp'
  from public.checkins c where c.id = current_setting('test.' || p_id)::uuid;
$$;

grant execute on function pg_temp.photo(text, text) to authenticated;

select pg_catalog.set_config('test.agym', pg_temp.add_plan('alice', 'trio', 'gym')::text, true);
select pg_catalog.set_config('test.bgym', pg_temp.add_plan('bob', 'trio', 'gym')::text, true);
select pg_catalog.set_config('test.cgym', pg_temp.add_plan('carol', 'trio', 'gym')::text, true);
select pg_catalog.set_config('test.dwalk', pg_temp.add_plan('dan', 'pair', 'walk')::text, true);
select pg_catalog.set_config('test.fgym', pg_temp.add_plan('frank', 'solo', 'gym')::text, true);

select tests.freeze_time('2026-11-16 00:30:00+00');
select private.tick_step_1_sessions();

select pg_catalog.set_config('test.a1', '00000000-0000-4000-a000-0000000072a1', true);
select pg_catalog.set_config('test.b1', '00000000-0000-4000-a000-0000000072b1', true);
select pg_catalog.set_config('test.c1', '00000000-0000-4000-a000-0000000072c1', true);
select pg_catalog.set_config('test.f1', '00000000-0000-4000-a000-0000000072f1', true);
select pg_temp.checkin('a1', 'agym');
select pg_temp.checkin('b1', 'bgym');
select pg_temp.checkin('c1', 'cgym');
select pg_temp.checkin('f1', 'fgym');

-- alice's held upload (never posted) and two avatar versions; one is current.
insert into storage.objects (bucket_id, name, owner_id)
values ('checkins', current_setting('test.trio') || '/00000000-0000-4000-a000-0000000072a9/1080.webp',
        tests.get_supabase_uid('alice')::text),
       ('avatars', tests.get_supabase_uid('alice') || '/00000000-0000-4000-a000-0000000072aa.webp',
        tests.get_supabase_uid('alice')::text),
       ('avatars', tests.get_supabase_uid('alice') || '/00000000-0000-4000-a000-0000000072ab.webp',
        tests.get_supabase_uid('alice')::text);
update public.profiles set avatar_path = tests.get_supabase_uid('alice') || '/00000000-0000-4000-a000-0000000072ab.webp'
where id = tests.get_supabase_uid('alice');

-- alice's device rows: a reminder, a notification, a pref and a push subscription.
insert into public.reminders (group_id, membership_id, commitment_id, local_time)
select c.group_id, c.membership_id, c.id, '07:00' from public.commitments c
where c.id = current_setting('test.agym')::uuid;
insert into public.notifications (user_id, group_id, type, params)
values (tests.get_supabase_uid('alice'), current_setting('test.trio')::uuid, 'nudge', '{}'::jsonb);
insert into public.notification_prefs (user_id, type, enabled)
values (tests.get_supabase_uid('alice'), 'nudge', false);
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
values (tests.get_supabase_uid('alice'), 'https://push.example/alice', 'k', 'a');
-- A miss of alice's in the feed.
insert into public.feed_events (group_id, kind, actor_id, payload)
values (current_setting('test.trio')::uuid, 'miss', tests.get_supabase_uid('alice'),
        pg_catalog.jsonb_build_object('actor_name', 'Alice'));

-- Locked week P: alice won with 80, bob 60, carol 40.
insert into public.group_weeks (group_id, week_start, lock_at, locked_at)
values (current_setting('test.trio')::uuid, '2026-11-09', '2026-11-19 00:00:00+00', '2026-11-19 00:00:00+00')
on conflict (group_id, week_start) do update set locked_at = excluded.locked_at;
insert into public.week_results
  (group_id, membership_id, user_id, week_start, weekly_points, sessions_done, sessions_planned, sessions_frozen, rank)
select m.group_id, m.id, m.user_id, '2026-11-09', v.points, v.done, 7, 0, v.rank
from public.memberships m
join public.profiles p on p.id = m.user_id
join (values ('Alice', 80, 6, 1), ('Bob', 60, 4, 2), ('Carol', 40, 3, 3)) v (name, points, done, rank)
  on v.name = p.display_name
where m.group_id = current_setting('test.trio')::uuid;
insert into public.week_commitment_results
  (group_id, commitment_id, membership_id, week_start, planned, done, frozen, target_met, streak_after)
select c.group_id, c.id, c.membership_id, '2026-11-09', 7, 6, 0, false, 0
from public.commitments c where c.id = current_setting('test.agym')::uuid;
insert into public.badge_awards (group_id, membership_id, user_id, badge_key, week_start)
select m.group_id, m.id, m.user_id, 'weekly_winner', '2026-11-09'
from public.memberships m
where m.group_id = current_setting('test.trio')::uuid and m.user_id = tests.get_supabase_uid('alice');
insert into public.group_week_results (group_id, week_start, scored, ranked, winner_user_ids)
values (current_setting('test.trio')::uuid, '2026-11-09', true, true, array[tests.get_supabase_uid('alice')]);
insert into public.feed_events (group_id, kind, payload)
values (current_setting('test.trio')::uuid, 'weekly_winner',
        pg_catalog.jsonb_build_object(
          'week_start', '2026-11-09', 'weekly_points', 80,
          'winner_user_ids', pg_catalog.jsonb_build_array(tests.get_supabase_uid('alice')),
          'winners', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'user_id', tests.get_supabase_uid('alice'), 'name', 'Alice'))));

-- ===== Votes before the deletion =====
select tests.freeze_time('2026-11-16 08:00:00+00');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.ch0', (select r.challenge_id::text from public.create_challenge(current_setting('test.c1')::uuid) r), true);
select tests.freeze_time('2026-11-16 08:01:00+00');
select tests.authenticate_as('bob');
select lives_ok(format('select * from public.cast_vote(''challenge'', %L, ''real'')', current_setting('test.ch0')), 'bob votes on ch0');
reset role;
select tests.freeze_time('2026-11-16 08:02:00+00');
select private.tick_step_3_close_votes();
select pg_catalog.set_config('test.ch0_before',
  (select ch.status || '|' || ch.fake_count || '|' || ch.real_count from public.challenges ch
   where ch.id = current_setting('test.ch0')::uuid), true);
select isnt(split_part(current_setting('test.ch0_before'), '|', 1), 'open', 'ch0 is closed before the deletion');

select tests.freeze_time('2026-11-16 09:00:00+00');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.ch1', (select r.challenge_id::text from public.create_challenge(current_setting('test.b1')::uuid) r), true);
select tests.authenticate_as('bob');
select pg_catalog.set_config('test.ch2', (select r.challenge_id::text from public.create_challenge(current_setting('test.a1')::uuid) r), true);

select tests.freeze_time('2026-11-16 11:00:00+00');
select tests.authenticate_as('dan');
select pg_catalog.set_config('test.frD', (select r.freeze_request_id::text from public.request_freeze(
  current_setting('test.dwalk')::uuid, 'sick',
  (select s.id from public.sessions s where s.commitment_id = current_setting('test.dwalk')::uuid
     and s.week_start = '2026-11-16' and s.slot = 1), null) r), true);
reset role;
select is((select f.status from public.freeze_requests f where f.id = current_setting('test.frD')::uuid),
  'pending', 'dan''s freeze waits on eve');

-- bob reads alice's photo before the deletion.
select tests.authenticate_as('bob');
select is((select pg_catalog.count(*)::integer from storage.objects o
           where o.bucket_id = 'checkins' and o.name = pg_temp.photo('a1', '360')), 1,
  'bob can read alice''s photo before the deletion');
reset role;

-- ===== alice deletes her account (admin of Trio) =====
select tests.freeze_time('2026-11-16 11:02:00+00');
select tests.authenticate_as('alice');
-- Remembered before the photo rows go.
select pg_catalog.set_config('test.a1_360', pg_temp.photo('a1', '360'), true);
select pg_catalog.set_config('test.a1_1080', pg_temp.photo('a1', '1080'), true);
select lives_ok('select public.delete_account()', 'alice deletes her account');
reset role;

select is((select pg_catalog.count(*)::integer from public.profiles p where p.id = tests.get_supabase_uid('alice')), 0,
  'alice''s profile is gone');
select is(
  (select p.display_name || ':' || m.role from public.memberships m join public.profiles p on p.id = m.user_id
   where m.group_id = current_setting('test.trio')::uuid and m.role = 'admin'),
  'Bob:admin', 'admin passes to bob, the longest-standing member');
select is(
  (select pg_catalog.count(*)::integer from public.memberships m
   where m.group_id = current_setting('test.trio')::uuid and m.user_id is null
     and m.ended_at is not null and m.end_reason = 'account_deleted'),
  1, 'alice''s membership row stays, ended (account_deleted) with user_id null');
select is(
  (select pg_catalog.count(*)::integer from public.feed_events e
   where e.group_id = current_setting('test.trio')::uuid and e.kind = 'member_left'
     and e.actor_id is null and e.payload ->> 'end_reason' = 'account_deleted'
     and e.payload -> 'actor_name' = 'null'::jsonb),
  1, 'the member_left event stays with actor and name gone ("Deleted member left.")');
select is(
  (select p.display_name from public.feed_events e join public.profiles p on p.id = e.subject_id
   where e.group_id = current_setting('test.trio')::uuid and e.kind = 'admin_handover'
     and e.actor_id is null and e.payload -> 'actor_name' = 'null'::jsonb),
  'Bob', 'the admin_handover event stays, naming bob');
select is(
  (select pg_catalog.count(*)::integer from public.feed_events e
   where e.kind in ('miss', 'member_joined', 'ruling') and e.group_id = current_setting('test.trio')::uuid
     and (e.payload ->> 'actor_name' = 'Alice' or e.payload ->> 'subject_name' = 'Alice'
          or e.payload ->> 'challenge_id' = current_setting('test.ch0'))),
  0, 'alice''s miss, join and the ruling she opened are deleted');
select is(
  (select pg_catalog.count(*)::integer from public.feed_events e
   where e.payload::text like '%Alice%' or e.payload::text like '%' || tests.get_supabase_uid('alice') || '%'),
  0, 'no feed payload names alice or holds her id');
select is(
  (select (e.payload -> 'winners') || (e.payload -> 'winner_user_ids') from public.feed_events e
   where e.kind = 'weekly_winner' and e.group_id = current_setting('test.trio')::uuid),
  '[{"name": null, "user_id": null}, null]'::jsonb,
  'the winner sticky keeps an unnamed winner entry and a null id');

select is((select pg_catalog.count(*)::integer from public.checkins c where c.user_id = tests.get_supabase_uid('alice')), 0,
  'alice''s check-ins are gone');
select is((select pg_catalog.count(*)::integer from public.commitments c where c.user_id = tests.get_supabase_uid('alice')), 0,
  'her commitments are gone');
select is((select pg_catalog.count(*)::integer from public.commitment_versions v where v.commitment_id = current_setting('test.agym')::uuid), 0,
  'with their versions');
select is((select pg_catalog.count(*)::integer from public.sessions s where s.user_id = tests.get_supabase_uid('alice')), 0,
  'and sessions');
select is((select pg_catalog.count(*)::integer from public.reminders r where r.commitment_id = current_setting('test.agym')::uuid), 0,
  'her reminders are gone');
select is((select pg_catalog.count(*)::integer from public.votes v where v.voter_id = tests.get_supabase_uid('alice')), 0,
  'her ballots are gone');
select is(
  (select pg_catalog.count(*)::integer from public.notifications n where n.user_id = tests.get_supabase_uid('alice'))
  + (select pg_catalog.count(*)::integer from public.notification_prefs n where n.user_id = tests.get_supabase_uid('alice'))
  + (select pg_catalog.count(*)::integer from public.push_subscriptions s where s.user_id = tests.get_supabase_uid('alice')),
  0, 'her notifications, prefs and push subscriptions are gone');
select is((select pg_catalog.count(*)::integer from public.checkins c where c.id = current_setting('test.b1')::uuid), 1,
  'bob''s check-in stays');
select is((select pg_catalog.count(*)::integer from public.commitments c where c.user_id = tests.get_supabase_uid('carol')), 1,
  'carol''s plan stays');

select is(
  (select ch.status || '|' || ch.cancel_reason || '|' || coalesce(ch.challenger_id::text, '-')
   from public.challenges ch where ch.id = current_setting('test.ch1')::uuid),
  'cancelled|account_deleted|-', 'her open challenge on bob is cancelled and kept with challenger_id null');
select is(
  (select ch.status || '|' || ch.fake_count || '|' || ch.real_count || ':' || coalesce(ch.challenger_id::text, '-')
   from public.challenges ch where ch.id = current_setting('test.ch0')::uuid),
  current_setting('test.ch0_before') || ':-', 'her closed challenge keeps its ruling with challenger_id null');
select is((select pg_catalog.count(*)::integer from public.challenges ch where ch.id = current_setting('test.ch2')::uuid), 0,
  'the challenge on her check-in goes with it');

-- Locked week P: numbers unchanged, references null.
select is(
  (select wr.weekly_points || '|' || wr.sessions_done || '|' || wr.rank || '|' || coalesce(wr.user_id::text, '-')
   from public.week_results wr
   where wr.group_id = current_setting('test.trio')::uuid and wr.week_start = '2026-11-09' and wr.user_id is null),
  '80|6|1|-', 'her locked week_results row keeps its numbers with user_id null');
select is(
  (select pg_catalog.string_agg(wr.weekly_points::text, ',' order by wr.rank) from public.week_results wr
   where wr.group_id = current_setting('test.trio')::uuid and wr.week_start = '2026-11-09'),
  '80,60,40', 'the locked week''s totals are unchanged');
select is(
  (select r.planned || '|' || r.done || '|' || coalesce(r.commitment_id::text, '-') from public.week_commitment_results r
   where r.group_id = current_setting('test.trio')::uuid and r.week_start = '2026-11-09'),
  '7|6|-', 'her locked per-habit row stays with commitment_id null');
select is(
  (select pg_catalog.count(*)::integer from public.badge_awards b
   where b.group_id = current_setting('test.trio')::uuid and b.user_id is null and b.badge_key = 'weekly_winner'),
  1, 'her badge award stays with user_id null');
select is(
  (select gr.winner_user_ids::text from public.group_week_results gr
   where gr.group_id = current_setting('test.trio')::uuid and gr.week_start = '2026-11-09'),
  '{NULL}', 'her id in winner_user_ids is replaced by null');

-- The Board and winner card, read by bob.
select tests.authenticate_as('bob');
select is(
  (select pg_catalog.string_agg(coalesce(b.display_name, 'Deleted member') || ':' || b.weekly_points || ':' || b.is_winner,
                                ',' order by b.rank)
   from public.get_board(current_setting('test.trio')::uuid, '2026-11-09') b),
  'Deleted member:80:true,Bob:60:false,Carol:40:false',
  'Board last week shows her anonymized row as the winner, numbers unchanged');
select is(
  (select pg_catalog.count(*)::integer from public.get_board(current_setting('test.trio')::uuid, '2026-11-16') b
   where b.user_id is null or b.display_name = 'Alice'),
  0, 'this week''s Board ranks without her');
select is(
  (select pg_catalog.count(*)::integer from public.get_board(current_setting('test.trio')::uuid, '2026-11-16') b),
  2, 'bob and carol stay on this week''s Board');
select is(
  (select pg_catalog.count(*)::integer from public.get_winner_week(current_setting('test.trio')::uuid, '2026-11-09') w
   where w.is_winner and w.user_id is null and w.display_name is null and w.weekly_points = 80),
  1, 'with its points and no name');
select is((select pg_catalog.count(*)::integer from storage.objects o
           where o.bucket_id = 'checkins' and o.name = current_setting('test.a1_360')), 0,
  'Storage refuses bob a read of her photo at once');
select is(
  (select pg_catalog.count(*)::integer from public.feed_items f
   where f.group_id = current_setting('test.trio')::uuid and f.actor_name = 'Alice'),
  0, 'the Feed has none of her items');
reset role;

-- The queue.
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.user_id = tests.get_supabase_uid('alice') and d.kind = 'object' and d.reason = 'account_deleted'
     and d.done_at is null),
  5, 'five object rows are queued for her');
select ok(
  (select pg_catalog.count(*) = 5 from private.storage_deletions d
   where d.user_id = tests.get_supabase_uid('alice') and d.kind = 'object'
     and (d.bucket, d.path) in (
       ('checkins', current_setting('test.a1_1080')),
       ('checkins', current_setting('test.a1_360')),
       ('checkins', current_setting('test.trio') || '/00000000-0000-4000-a000-0000000072a9/1080.webp'),
       ('avatars', tests.get_supabase_uid('alice') || '/00000000-0000-4000-a000-0000000072aa.webp'),
       ('avatars', tests.get_supabase_uid('alice') || '/00000000-0000-4000-a000-0000000072ab.webp'))),
  'both renditions, the held upload and every avatar version');
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.kind = 'auth_user' and d.user_id = tests.get_supabase_uid('alice')
     and d.bucket = 'auth' and d.path = tests.get_supabase_uid('alice')::text and d.done_at is null),
  1, 'one auth_user row is queued');
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.path like '%' || current_setting('test.b1') || '%'),
  0, 'nothing of bob''s is queued');

-- Claim: the Auth user only after her objects are done.
select tests.unfreeze_time();
update private.storage_deletions set next_attempt_at = pg_catalog.now() - interval '1 second' where done_at is null;
select is(
  (select pg_catalog.count(*)::integer from private.claim_storage_deletions(200) c
   where c.user_id = tests.get_supabase_uid('alice') and c.kind = 'auth_user'),
  0, 'the auth_user row is not claimed while her objects are pending');
select private.finish_storage_deletion(d.id, null)
from private.storage_deletions d
where d.user_id = tests.get_supabase_uid('alice') and d.kind = 'object';
update private.storage_deletions set next_attempt_at = pg_catalog.now() - interval '1 second' where done_at is null;
select is(
  (select c.kind || ':' || c.path from private.claim_storage_deletions(200) c
   where c.user_id = tests.get_supabase_uid('alice')),
  'auth_user:' || tests.get_supabase_uid('alice'), 'once they are done the auth_user row is claimed');

-- ===== Repeat call and profile setup =====
select tests.authenticate_as('alice');
select lives_ok('select public.delete_account()', 'a second delete_account succeeds');
reset role;
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d where d.user_id = tests.get_supabase_uid('alice')),
  6, 'and queues nothing new');
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.user_id = tests.get_supabase_uid('alice') and d.done_at is null and d.kind = 'object'),
  0, 'done rows are not armed again by the repeat');
select tests.authenticate_as('alice');
select throws_ok($$ select public.save_profile('Alice again', 'UTC') $$, 'P0001', 'account_deleting',
  'profile setup raises account_deleting while the Auth user is not gone');
select tests.authenticate_as('gus');
select lives_ok($$ select public.save_profile('Gus', 'UTC') $$, 'profile setup still works for anyone else');
reset role;

-- ===== eve deletes, the second member of a pair, while dan's freeze is pending =====
select tests.freeze_time('2026-11-16 11:05:00+00');
select tests.authenticate_as('eve');
select lives_ok('select public.delete_account()', 'eve deletes her account');
reset role;
select is((select f.status from public.freeze_requests f where f.id = current_setting('test.frD')::uuid),
  'approved', 'dan, alone now, has his pending freeze approved');
select is(
  (select p.display_name || ':' || m.role from public.memberships m join public.profiles p on p.id = m.user_id
   where m.group_id = current_setting('test.pair')::uuid and m.ended_at is null),
  'Dan:admin', 'dan stays the only (admin) member of Pair');

-- ===== frank deletes, the last member of Solo =====
select tests.authenticate_as('frank');
select lives_ok('select public.delete_account()', 'frank deletes his account');
reset role;
select is((select pg_catalog.count(*)::integer from public.groups g where g.id = current_setting('test.solo')::uuid), 0,
  'Solo is deleted with its last member');
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.reason = 'group_deleted' and pg_catalog.starts_with(d.path, current_setting('test.solo') || '/')),
  2, 'and its photos are queued (group_deleted)');
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.reason = 'group_deleted' and d.user_id = tests.get_supabase_uid('frank')
     and pg_catalog.starts_with(d.path, current_setting('test.solo') || '/')),
  2, 'his pending group photo rows carry his user id, so his Auth user waits for them');
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d
   where d.kind = 'auth_user' and d.user_id = tests.get_supabase_uid('frank')),
  1, 'frank''s auth_user row is queued');
select tests.unfreeze_time();
update private.storage_deletions set next_attempt_at = pg_catalog.now() - interval '1 second' where done_at is null;
select is(
  (select pg_catalog.count(*)::integer from private.claim_storage_deletions(200) c
   where c.user_id = tests.get_supabase_uid('frank') and c.kind = 'auth_user'),
  0, 'frank''s auth_user row waits while his group photo rows are pending');
select private.finish_storage_deletion(d.id, null)
from private.storage_deletions d
where d.user_id = tests.get_supabase_uid('frank') and d.kind = 'object';
update private.storage_deletions set next_attempt_at = pg_catalog.now() - interval '1 second' where done_at is null;
select is(
  (select pg_catalog.count(*)::integer from private.claim_storage_deletions(200) c
   where c.user_id = tests.get_supabase_uid('frank') and c.kind = 'auth_user'),
  1, 'and is claimed once they are done');

-- ===== A caller without a profile =====
select tests.authenticate_as('hal');
select lives_ok('select public.delete_account()', 'hal, who never set up a profile, deletes his account');
select lives_ok('select public.delete_account()', 'and again');
select throws_ok($$ select public.save_profile('Hal', 'UTC') $$, 'P0001', 'account_deleting',
  'hal cannot set up a profile now');
select tests.clear_authentication();
select throws_ok('select public.delete_account()', '42501', null, 'anon cannot call delete_account');
reset role;
select is(
  (select pg_catalog.count(*)::integer from private.storage_deletions d where d.user_id = tests.get_supabase_uid('hal')),
  1, 'hal has exactly one (auth_user) row');

select * from finish();
rollback;
