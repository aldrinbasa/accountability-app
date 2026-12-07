-- Abuse limits (Story 7.3): private.rate_cap and its grants, each RPC cap at the limit and one
-- over (create_invite, set_reminders, post_checkin, create_challenge), the idempotent post_checkin
-- retry at the cap, the check-in cap across a member-local midnight and on a DST day, the checkins
-- upload policy's 80-per-24 h count, and the two buckets' size and MIME limits (AD-15).
--
-- Cast: alice (admin), bob and carol (all Europe/London) are in "Crew". London falls back from BST
-- to GMT at 02:00 on Sun 25 Oct 2026, so that Sunday runs Sat 24 Oct 23:00 UTC to Mon 26 Oct 00:00
-- UTC. November is GMT (London time = UTC).
-- Rows that only fill a count (check-ins, challenges, objects) are inserted directly as the owner;
-- the call that crosses the cap goes through the RPC or the policy as the member.
begin;
set local timezone = 'UTC';
select plan(32);

select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');
select tests.create_supabase_user('carol');

-- ===== rate_cap: shape, values, grants =====
select ok(
  pg_catalog.to_regprocedure('private.rate_cap(text)') is not null,
  'private.rate_cap(text) exists'
);
select ok(
  (select 'search_path=""' = any (p.proconfig) and not p.prosecdef and p.provolatile = 'i'
   from pg_catalog.pg_proc p where p.oid = 'private.rate_cap(text)'::regprocedure),
  'rate_cap is immutable, security invoker, search_path pinned'
);
select is(
  array[private.rate_cap('open_invites_per_group'), private.rate_cap('reminders_per_commitment'),
        private.rate_cap('checkins_per_member_day'), private.rate_cap('challenges_per_member_24h'),
        private.rate_cap('checkin_uploads_per_member_24h')],
  array[20, 10, 30, 20, 80],
  'the caps: 20 invites, 10 reminders, 30 check-ins a day, 20 challenges a day, 80 uploads a day'
);
select throws_ok(
  $$ select private.rate_cap('nope') $$,
  'P0001', 'unknown_rate_cap: nope', 'an unknown cap key raises'
);
select ok(
  not has_function_privilege('authenticated', 'private.rate_cap(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.rate_cap(text)', 'EXECUTE')
  and not has_function_privilege('public', 'private.rate_cap(text)', 'EXECUTE'),
  'no client role can execute rate_cap'
);
select ok(
  has_function_privilege('authenticated', 'public.create_invite(uuid, boolean)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.set_reminders(uuid, time[])', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.post_checkin(uuid, uuid, timestamptz, text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.create_challenge(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.create_invite(uuid, boolean)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.set_reminders(uuid, time[])', 'EXECUTE')
  and not has_function_privilege('anon', 'public.post_checkin(uuid, uuid, timestamptz, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.create_challenge(uuid)', 'EXECUTE'),
  'the capped RPCs stay authenticated-only'
);

-- ===== Buckets =====
select ok(
  (select b.file_size_limit = 1048576 and b.allowed_mime_types = array['image/webp']
   from storage.buckets b where b.id = 'checkins'),
  'bucket checkins: 1 MB, image/webp only'
);
select ok(
  (select b.file_size_limit = 204800 and b.allowed_mime_types = array['image/webp']
   from storage.buckets b where b.id = 'avatars'),
  'bucket avatars: 200 KB, image/webp only'
);

-- ===== Profiles and the group =====
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'Europe/London');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'Europe/London');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'Europe/London');

select tests.authenticate_as('alice');
select pg_catalog.set_config('test.g1', public.create_group('Crew')::text, true);
select pg_catalog.set_config('test.code',
  (select code from public.create_invite(current_setting('test.g1')::uuid, false)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.code'));
select tests.authenticate_as('carol');
select public.join_group(current_setting('test.code'));

-- ===== Invites: more than 20 unexpired raises =====
-- One expired invite never counts.
reset role;
insert into public.invites (group_id, code, created_by, expires_at, created_at)
values (current_setting('test.g1')::uuid, 'ZZZZZZ', tests.get_supabase_uid('alice'),
        pg_catalog.now() - interval '1 day', pg_catalog.now() - interval '8 days');
-- 1 open from the join above + 18 more = 19.
select tests.authenticate_as('alice');
do $$
begin
  for i in 1..18 loop
    perform public.create_invite(current_setting('test.g1')::uuid, true);
  end loop;
end $$;
select is(
  (select pg_catalog.count(*)::integer from public.invites i
   where i.group_id = current_setting('test.g1')::uuid and i.expires_at > pg_catalog.now()),
  19, '19 unexpired invites (the expired one aside)'
);
select lives_ok(
  format($$ select public.create_invite(%L, true) $$, current_setting('test.g1')),
  'the 20th unexpired invite is allowed'
);
select throws_ok(
  format($$ select public.create_invite(%L, true) $$, current_setting('test.g1')),
  'P0001', 'rate_limited', 'a 21st unexpired invite raises rate_limited'
);
select is(
  (select pg_catalog.count(*)::integer from public.invites i
   where i.group_id = current_setting('test.g1')::uuid and i.expires_at > pg_catalog.now()),
  20, 'nothing was written by the refused call'
);
select lives_ok(
  format($$ select public.create_invite(%L, false) $$, current_setting('test.g1')),
  'asking for the current invite (no insert) still works at the cap'
);

-- ===== Frozen clock =====
reset role;
alter function public.post_checkin(uuid, uuid, timestamptz, text) set search_path = test_overrides, pg_catalog;
alter function public.create_challenge(uuid) set search_path = test_overrides, pg_catalog;
alter function public.set_reminders(uuid, time[]) set search_path = test_overrides, pg_catalog;
alter function public.add_commitment(uuid, text, uuid, text, text, integer[], integer, date)
  set search_path = test_overrides, pg_catalog;
alter function private.commitment_is_active(public.commitments) set search_path = test_overrides, pg_catalog;
alter function private.session_status(public.sessions) set search_path = test_overrides, pg_catalog;
alter function private.close_vote(uuid) set search_path = test_overrides, pg_catalog;

select tests.freeze_time('2026-10-13 12:00:00+00');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.run', (select a.commitment_id::text
  from public.add_commitment(current_setting('test.g1')::uuid, p_preset_key => 'run',
    p_schedule_type => 'times_per_week', p_target => 3) a), true);
select tests.authenticate_as('carol');
select pg_catalog.set_config('test.walk', (select a.commitment_id::text
  from public.add_commitment(current_setting('test.g1')::uuid, p_preset_key => 'walk',
    p_schedule_type => 'times_per_week', p_target => 7) a), true);

-- Photos for every check-in posted through the RPC below (ids p1..p6), owned by alice.
select pg_catalog.set_config('test.p1', '00000000-0000-4000-a000-0000000007a1', true);
select pg_catalog.set_config('test.p2', '00000000-0000-4000-a000-0000000007a2', true);
select pg_catalog.set_config('test.p3', '00000000-0000-4000-a000-0000000007a3', true);
select pg_catalog.set_config('test.p4', '00000000-0000-4000-a000-0000000007a4', true);
select pg_catalog.set_config('test.p5', '00000000-0000-4000-a000-0000000007a5', true);
select pg_catalog.set_config('test.p6', '00000000-0000-4000-a000-0000000007a6', true);
reset role;
insert into storage.objects (bucket_id, name, owner_id)
select 'checkins', current_setting('test.g1') || '/' || current_setting('test.' || p.id) || '/' || s.size || '.webp',
       tests.get_supabase_uid('alice')::text
from (values ('p1'), ('p2'), ('p3'), ('p4'), ('p5'), ('p6')) p(id)
cross join (values ('1080'), ('360')) s(size);

-- Fills alice's count with `n` check-ins received at `at` (no photos needed for existing rows).
create function tests.abuse_fill_checkins(p_n integer, p_at timestamptz) returns void
language sql as $$
  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
  select pg_catalog.gen_random_uuid(), current_setting('test.g1')::uuid, tests.get_supabase_uid('alice'),
         current_setting('test.run')::uuid, null, p_at, p_at, p_at, false
  from pg_catalog.generate_series(1, p_n);
$$;

-- Runs a post as alice and records the error code and DETAIL in test.err / test.detail.
create function tests.abuse_try_post(p_id text, p_captured timestamptz) returns void
language plpgsql as $$
declare
  v_detail text;
begin
  perform pg_catalog.set_config('test.err', '', true);
  perform pg_catalog.set_config('test.detail', '', true);
  perform public.post_checkin(current_setting(p_id)::uuid, current_setting('test.run')::uuid, p_captured, null);
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  perform pg_catalog.set_config('test.err', sqlerrm, true);
  perform pg_catalog.set_config('test.detail', coalesce(v_detail, ''), true);
end;
$$;
grant execute on function tests.abuse_try_post(text, timestamptz) to authenticated;

-- ===== Check-ins: a DST day (Sun 25 Oct, 25 hours) =====
-- 30 on Sunday local: the first at 00:30 BST (Sat 23:30 UTC). One on Saturday local never counts.
select tests.abuse_fill_checkins(1, '2026-10-24 22:30:00+00');
select tests.abuse_fill_checkins(29, '2026-10-24 23:30:00+00');
select tests.freeze_time('2026-10-25 23:00:00+00');
select tests.authenticate_as('alice');
select tests.abuse_try_post('test.p1', '2026-10-25 22:59:00+00');
select is(current_setting('test.err'), '', 'DST Sunday 23:00 GMT: the 30th check-in of the day is allowed');
select tests.abuse_try_post('test.p2', '2026-10-25 22:59:30+00');
select is(current_setting('test.err'), 'rate_limited', 'the 31st check-in of the DST Sunday raises rate_limited');
select is(
  (current_setting('test.detail')::json ->> 'retry_at')::timestamptz,
  '2026-10-26 00:00:00+00'::timestamptz,
  'DETAIL retry_at is the next London midnight (the 25-hour day''s end)'
);
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.checkins c where c.id = current_setting('test.p2')::uuid),
  0, 'the refused post wrote nothing'
);

-- Idempotent retry of the 30th at the cap: the same id and payload return the row.
select tests.authenticate_as('alice');
select is(
  (select r.checkin_id::text from public.post_checkin(current_setting('test.p1')::uuid,
     current_setting('test.run')::uuid, '2026-10-25 22:59:00+00', null) r),
  current_setting('test.p1'),
  'an idempotent retry of an existing id is never rate-limited'
);

-- Across the local midnight: Monday 00:10 GMT is a new day.
select tests.freeze_time('2026-10-26 00:10:00+00');
select tests.authenticate_as('alice');
select tests.abuse_try_post('test.p2', '2026-10-26 00:09:00+00');
select is(current_setting('test.err'), '', 'after the local midnight the held check-in goes through');

-- ===== Check-ins: an ordinary November day =====
-- 29 today (GMT), 5 yesterday evening (do not count).
reset role;
select tests.abuse_fill_checkins(5, '2026-11-17 23:30:00+00');
select tests.abuse_fill_checkins(29, '2026-11-18 08:00:00+00');
select tests.freeze_time('2026-11-18 20:00:00+00');
-- ===== Reminders: 10 allowed, 11 raise =====
select tests.authenticate_as('alice');
select lives_ok(
  format($$ select public.set_reminders(%L, array['01:00','02:00','03:00','04:00','05:00','06:00','07:00','08:00','09:00','10:00']::time[]) $$,
    current_setting('test.run')),
  '10 reminders on one habit are allowed'
);
select throws_ok(
  format($$ select public.set_reminders(%L, array['01:00','02:00','03:00','04:00','05:00','06:00','07:00','08:00','09:00','10:00','11:00']::time[]) $$,
    current_setting('test.run')),
  'P0001', 'rate_limited', '11 reminders raise rate_limited'
);
select is(
  (select pg_catalog.count(*)::integer from public.reminders r
   where r.commitment_id = current_setting('test.run')::uuid),
  10, 'the refused call left the 10 reminders as they were'
);

select tests.authenticate_as('alice');
select tests.abuse_try_post('test.p3', '2026-11-18 19:59:00+00');
select is(current_setting('test.err'), '', 'the 30th check-in of the day is allowed');
select tests.abuse_try_post('test.p4', '2026-11-18 19:59:30+00');
select is(current_setting('test.err'), 'rate_limited', 'the 31st check-in of the day raises rate_limited');
select is(
  (current_setting('test.detail')::json ->> 'retry_at')::timestamptz,
  '2026-11-19 00:00:00+00'::timestamptz,
  'DETAIL retry_at is the next London midnight'
);
select tests.freeze_time('2026-11-19 00:01:00+00');
select tests.authenticate_as('alice');
select tests.abuse_try_post('test.p4', '2026-11-19 00:00:30+00');
select is(current_setting('test.err'), '', 'one minute past midnight the next day''s first check-in posts');

-- ===== Challenges: 20 in 24 h allowed, the 21st raises =====
-- 21 of carol's check-ins received now; bob already opened 19 challenges in the last 24 h (plus one
-- 25 h ago that no longer counts).
reset role;
select tests.freeze_time('2026-11-19 12:00:00+00');
insert into public.checkins
  (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
select ('00000000-0000-4000-a000-0000000008' || pg_catalog.lpad(n::text, 2, '0'))::uuid,
       current_setting('test.g1')::uuid, tests.get_supabase_uid('carol'),
       current_setting('test.walk')::uuid, null,
       '2026-11-19 11:00:00+00', '2026-11-19 11:00:00+00', '2026-11-19 11:00:00+00', false
from pg_catalog.generate_series(1, 22) n;
insert into public.challenges
  (group_id, checkin_id, challenger_id, subject_user_id, opened_at, closes_at, closed_at, status, cancel_reason)
select current_setting('test.g1')::uuid,
       ('00000000-0000-4000-a000-0000000008' || pg_catalog.lpad(n::text, 2, '0'))::uuid,
       tests.get_supabase_uid('bob'), tests.get_supabase_uid('carol'),
       case when n = 1 then timestamptz '2026-11-18 11:00:00+00' else timestamptz '2026-11-19 11:30:00+00' end,
       timestamptz '2026-11-19 11:30:00+00', timestamptz '2026-11-19 11:30:00+00', 'cancelled', 'test'
from pg_catalog.generate_series(1, 20) n;
select tests.authenticate_as('bob');
select lives_ok(
  format($$ select public.create_challenge(%L) $$, '00000000-0000-4000-a000-000000000821'),
  'the 20th challenge in 24 h is allowed (one 25 h old does not count)'
);
select throws_ok(
  format($$ select public.create_challenge(%L) $$, '00000000-0000-4000-a000-000000000822'),
  'P0001', 'rate_limited', 'a 21st challenge in 24 h raises rate_limited'
);
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.challenges ch
   where ch.checkin_id = '00000000-0000-4000-a000-000000000822'),
  0, 'the refused challenge wrote nothing'
);

-- ===== Uploads: 80 objects in 24 h =====
-- bob owns 79 checkins objects from the last 24 h and 5 from 2 days ago (do not count).
insert into storage.objects (bucket_id, name, owner_id, created_at)
select 'checkins', current_setting('test.g1') || '/' || pg_catalog.gen_random_uuid() || '/360.webp',
       tests.get_supabase_uid('bob')::text,
       case when n <= 5 then pg_catalog.now() - interval '2 days' else pg_catalog.now() - interval '1 hour' end
from pg_catalog.generate_series(1, 84) n;
select tests.authenticate_as('bob');
select lives_ok(
  format($$ insert into storage.objects (bucket_id, name, owner_id) values ('checkins', %L, %L) $$,
    current_setting('test.g1') || '/00000000-0000-4000-a000-0000000007b1/1080.webp',
    tests.get_supabase_uid('bob')::text),
  'the 80th upload in 24 h is allowed'
);
select throws_ok(
  format($$ insert into storage.objects (bucket_id, name, owner_id) values ('checkins', %L, %L) $$,
    current_setting('test.g1') || '/00000000-0000-4000-a000-0000000007b1/360.webp',
    tests.get_supabase_uid('bob')::text),
  '42501', null, 'an 81st upload in 24 h is refused by the INSERT policy'
);
-- carol (no recent uploads) is unaffected.
select tests.authenticate_as('carol');
select lives_ok(
  format($$ insert into storage.objects (bucket_id, name, owner_id) values ('checkins', %L, %L) $$,
    current_setting('test.g1') || '/00000000-0000-4000-a000-0000000007c1/1080.webp',
    tests.get_supabase_uid('carol')::text),
  'another member''s upload is unaffected'
);

select * from finish();
rollback;
