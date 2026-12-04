-- push-send (Story 6.3): the Vault secret and its check, the function URL, claim_push_batch (order,
-- limit, skip locked across two sessions, stale reclaim, exclude, membership and subscription
-- facts), finish_push (each outcome, retry to failed, gone subscriptions), ping_push_send (only
-- when a fresh row waits, never without the URL) and the tick running the ping; grants per role.
begin;
select plan(62);

-- ===== Functions and grants =====
select has_function('private', 'push_send_secret_ok', array['text'], 'private.push_send_secret_ok(text) exists');
select has_function('private', 'set_push_send_url', array['text'], 'private.set_push_send_url(text) exists');
select has_function('private', 'claim_push_batch', array['integer', 'uuid[]'], 'private.claim_push_batch(integer, uuid[]) exists');
select has_function('private', 'finish_push', array['uuid', 'text', 'uuid[]'], 'private.finish_push(uuid, text, uuid[]) exists');
select has_function('private', 'ping_push_send', array[]::text[], 'private.ping_push_send() exists');
select ok(
  not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid in ('private.push_send_secret_ok(text)'::regprocedure,
                    'private.set_push_send_url(text)'::regprocedure,
                    'private.claim_push_batch(integer, uuid[])'::regprocedure,
                    'private.finish_push(uuid, text, uuid[])'::regprocedure,
                    'private.ping_push_send()'::regprocedure)
      and (p.prosecdef or not (p.proconfig @> array['search_path=""']))),
  'the five functions are security invoker with an empty search_path'
);
select ok(
  not has_function_privilege('authenticated', 'private.push_send_secret_ok(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.push_send_secret_ok(text)', 'EXECUTE')
  and not has_function_privilege('public', 'private.push_send_secret_ok(text)', 'EXECUTE'),
  'authenticated, anon and PUBLIC cannot execute push_send_secret_ok'
);
select ok(
  not has_function_privilege('authenticated', 'private.set_push_send_url(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.set_push_send_url(text)', 'EXECUTE')
  and not has_function_privilege('public', 'private.set_push_send_url(text)', 'EXECUTE'),
  'authenticated, anon and PUBLIC cannot execute set_push_send_url'
);
select ok(
  not has_function_privilege('authenticated', 'private.claim_push_batch(integer, uuid[])', 'EXECUTE')
  and not has_function_privilege('anon', 'private.claim_push_batch(integer, uuid[])', 'EXECUTE')
  and not has_function_privilege('public', 'private.claim_push_batch(integer, uuid[])', 'EXECUTE'),
  'authenticated, anon and PUBLIC cannot execute claim_push_batch'
);
select ok(
  not has_function_privilege('authenticated', 'private.finish_push(uuid, text, uuid[])', 'EXECUTE')
  and not has_function_privilege('anon', 'private.finish_push(uuid, text, uuid[])', 'EXECUTE')
  and not has_function_privilege('public', 'private.finish_push(uuid, text, uuid[])', 'EXECUTE'),
  'authenticated, anon and PUBLIC cannot execute finish_push'
);
select ok(
  not has_function_privilege('authenticated', 'private.ping_push_send()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.ping_push_send()', 'EXECUTE')
  and not has_function_privilege('public', 'private.ping_push_send()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.tick()', 'EXECUTE'),
  'authenticated, anon and PUBLIC cannot execute ping_push_send (nor tick)'
);

-- ===== The secret =====
select ok(
  (select s.decrypted_secret ~ '^[0-9a-f]{64}$' from vault.decrypted_secrets s where s.name = 'push_send_secret'),
  'the migration created push_send_secret in Vault: 64 lowercase hex characters (push-send checks that shape)'
);
select ok(
  private.push_send_secret_ok((select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'push_send_secret')),
  'push_send_secret_ok accepts the Vault secret'
);
select ok(not private.push_send_secret_ok('nope'), 'push_send_secret_ok refuses a wrong secret');
select ok(
  not private.push_send_secret_ok(null) and not private.push_send_secret_ok(''),
  'push_send_secret_ok refuses null and empty'
);

-- ===== The function URL =====
select lives_ok($$ select private.set_push_send_url('https://abc.supabase.co/functions/v1/push-send') $$,
  'set_push_send_url stores a function URL');
select private.set_push_send_url('https://xyz.supabase.co/functions/v1/push-send');
select results_eq(
  $$ select s.decrypted_secret collate "default" from vault.decrypted_secrets s where s.name = 'push_send_url' $$,
  $$ values ('https://xyz.supabase.co/functions/v1/push-send'::text) $$,
  'a second call replaces it (one push_send_url secret)'
);
select throws_ok($$ select private.set_push_send_url('http://xyz.supabase.co/functions/v1/push-send') $$,
  'P0001', 'invalid_push_send_url', 'a non-https URL is refused');
select throws_ok($$ select private.set_push_send_url('https://xyz.supabase.co/functions/v1/other') $$,
  'P0001', 'invalid_push_send_url', 'a URL for another function is refused');

-- ===== Two sessions never claim the same row =====
-- Committed fixtures through dblink (rows this transaction creates are invisible to other
-- sessions): session 1 claims one row inside an open transaction, session 2 then claims all it can
-- and must not get that row. Everything is deleted again, even when an assertion fails.
do $$
declare
  v_conn text;
  v_user uuid := pg_catalog.gen_random_uuid();
  v_group uuid := pg_catalog.gen_random_uuid();
  v_held text;
  v_other text[];
  v_error text;
begin
  create extension if not exists dblink with schema extensions;
  v_conn := pg_catalog.format('host=%s port=%s dbname=%s user=postgres password=postgres',
    coalesce(pg_catalog.host(pg_catalog.inet_server_addr()), '127.0.0.1'),
    coalesce(pg_catalog.inet_server_port(), 5432),
    pg_catalog.current_database());
  perform extensions.dblink_connect('proofy_claim_1', v_conn);
  perform extensions.dblink_connect('proofy_claim_2', v_conn);
  begin
    perform extensions.dblink_exec('proofy_claim_2', pg_catalog.format(
      'insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
         values (%L, %L, ''{}'', ''{}'', now(), now());
       insert into public.groups (id, name, time_zone) values (%L, ''Claim test'', ''UTC'');
       insert into public.notifications (user_id, group_id, type, push_status)
         values (%L, %L, ''nudge'', ''pending''), (%L, %L, ''nudge'', ''pending'');',
      v_user, v_user::text || '@claim.test', v_group, v_user, v_group, v_user, v_group));
    perform extensions.dblink_exec('proofy_claim_1', 'begin');
    select t.id into v_held
    from extensions.dblink('proofy_claim_1', 'select id::text from private.claim_push_batch(1)') as t(id text);
    select pg_catalog.array_agg(t.id) into v_other
    from extensions.dblink('proofy_claim_2', 'select id::text from private.claim_push_batch(100)') as t(id text);
    if v_held is null then
      v_error := 'session 1 claimed nothing';
    elsif v_held = any (coalesce(v_other, '{}')) then
      v_error := 'session 2 claimed the row session 1 holds';
    elsif coalesce(pg_catalog.cardinality(v_other), 0) = 0 then
      v_error := 'session 2 claimed nothing, not even the free row';
    end if;
  exception when others then
    v_error := sqlerrm;
  end;
  perform extensions.dblink_exec('proofy_claim_1', 'rollback');
  perform extensions.dblink_exec('proofy_claim_2', pg_catalog.format(
    'delete from public.groups where id = %L; delete from auth.users where id = %L;', v_group, v_user));
  perform extensions.dblink_disconnect('proofy_claim_1');
  perform extensions.dblink_disconnect('proofy_claim_2');
  if v_error is not null then
    raise exception 'concurrent claims: %', v_error;
  end if;
end;
$$;
select pass('two sessions claiming at once never get the same row (skip locked; dblink, CI only)');

-- ===== Fixtures: alice's group Hikers, bob joins, carol is not a member =====
select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');
select tests.create_supabase_user('carol');
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'UTC');
select tests.authenticate_as('alice');
select pg_catalog.set_config('test.g1', public.create_group('Hikers')::text, true);
select pg_catalog.set_config('test.c1', (select code from public.create_invite(current_setting('test.g1')::uuid)), true);
select tests.authenticate_as('bob');
select public.join_group(current_setting('test.c1'));
reset role;

alter function private.claim_push_batch(integer, uuid[]) set search_path = test_overrides, pg_catalog;
alter function private.finish_push(uuid, text, uuid[]) set search_path = test_overrides, pg_catalog;
alter function private.ping_push_send() set search_path = test_overrides, pg_catalog;
alter function private.tick() set search_path = test_overrides, pg_catalog;
select tests.freeze_time('2027-03-01 12:00:00+00');

-- r1 alice nudge (oldest), r2 bob vote, r3 carol (not a member), r4 alice push not wanted, r5 alice
-- already sent.
create function pg_temp.q(p_user text, p_type text, p_target_kind text, p_week date, p_minutes integer)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  v_id := private.queue_notification(tests.get_supabase_uid(p_user), current_setting('test.g1')::uuid,
    p_type, p_target_kind, case when p_target_kind in ('challenge', 'freeze', 'checkin') then gen_random_uuid() end,
    p_week, null, null, '{"group_name": "Hikers"}'::jsonb, null);
  update public.notifications set created_at = '2027-03-01 12:00:00+00'::timestamptz - pg_catalog.make_interval(mins => p_minutes)
  where id = v_id;
  return v_id;
end;
$$;
select pg_catalog.set_config('test.r1', pg_temp.q('alice', 'nudge', null, null, 10)::text, true);
select pg_catalog.set_config('test.r2', pg_temp.q('bob', 'votes_to_cast', 'challenge', null, 5)::text, true);
select pg_catalog.set_config('test.r3', pg_temp.q('carol', 'overtaken', null, null, 4)::text, true);
select pg_catalog.set_config('test.r4', pg_temp.q('alice', 'weekly_winner', 'week', '2027-02-22', 3)::text, true);
select pg_catalog.set_config('test.r5', pg_temp.q('alice', 'overtaken', null, null, 2)::text, true);
update public.notifications set push_wanted = false, push_status = null where id = current_setting('test.r4')::uuid;
update public.notifications set push_status = 'sent' where id = current_setting('test.r5')::uuid;

-- alice: 12 subscriptions seen one minute apart (s1 oldest .. s12 newest); bob and carol: none yet.
alter table public.push_subscriptions disable trigger push_subscriptions_seen;
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, last_seen_at)
select tests.get_supabase_uid('alice'), 'https://fcm.googleapis.com/fcm/send/a' || i, 'p' || i, 'k' || i,
       '2027-03-01 10:00:00+00'::timestamptz + pg_catalog.make_interval(mins => i)
from pg_catalog.generate_series(1, 12) i;
alter table public.push_subscriptions enable trigger push_subscriptions_seen;

-- ===== claim_push_batch =====
select results_eq(
  $$ select id, is_member, pg_catalog.jsonb_array_length(subscriptions) from private.claim_push_batch(2) $$,
  $$ values (current_setting('test.r1')::uuid, true, 10), (current_setting('test.r2')::uuid, true, 0) $$,
  'a claim of 2 returns the two oldest wanted pending rows, with membership and up to 10 subscriptions'
);
select results_eq(
  $$ select push_status, push_claimed_at from public.notifications
     where id in (current_setting('test.r1')::uuid, current_setting('test.r2')::uuid) $$,
  $$ values ('sending'::text, '2027-03-01 12:00:00+00'::timestamptz), ('sending'::text, '2027-03-01 12:00:00+00'::timestamptz) $$,
  'claimed rows are sending, claimed now'
);
select results_eq(
  $$ select id, is_member, subscriptions from private.claim_push_batch(100) $$,
  $$ values (current_setting('test.r3')::uuid, false, '[]'::jsonb) $$,
  'the next claim skips sending, unwanted and sent rows; a non-member''s row says is_member false'
);
select is((select count(*)::integer from private.claim_push_batch(100)), 0, 'then nothing is left to claim');

select tests.freeze_time('2027-03-01 12:04:00+00');
select is((select count(*)::integer from private.claim_push_batch(100)), 0, 'a row claimed 4 minutes ago is not reclaimed');
select tests.freeze_time('2027-03-01 12:06:00+00');
select results_eq(
  $$ select id from private.claim_push_batch(100) $$,
  $$ values (current_setting('test.r1')::uuid), (current_setting('test.r2')::uuid), (current_setting('test.r3')::uuid) $$,
  'rows claimed more than 5 minutes ago are reclaimed, oldest first'
);

-- The subscription facts on a fresh claim of r1.
update public.notifications set push_status = 'pending' where id = current_setting('test.r1')::uuid;
create temp table claimed_r1 as select * from private.claim_push_batch(1);
select is(
  (select pg_catalog.array_agg(e ->> 'endpoint' order by o) from claimed_r1 c,
     pg_catalog.jsonb_array_elements(c.subscriptions) with ordinality as x(e, o)),
  (select pg_catalog.array_agg('https://fcm.googleapis.com/fcm/send/a' || i order by i desc)
   from pg_catalog.generate_series(3, 12) i),
  'subscriptions are the 10 most recently seen, newest first'
);
select is(
  (select pg_catalog.array_agg(k order by k) from claimed_r1 c,
     pg_catalog.jsonb_object_keys(c.subscriptions -> 0) k),
  array['auth', 'endpoint', 'id', 'p256dh'],
  'each subscription carries only id, endpoint, p256dh and auth'
);
select results_eq(
  $$ select user_id, group_id, type, params, created_at, push_attempts from claimed_r1 $$,
  $$ select user_id, group_id, type, params, created_at, push_attempts from public.notifications
     where id = current_setting('test.r1')::uuid $$,
  'a claimed row carries its recipient, group, type, params, created_at and attempts'
);

-- Exclude: r1 back to pending, excluded from this run's claim.
update public.notifications set push_status = 'pending' where id = current_setting('test.r1')::uuid;
select is((select count(*)::integer from private.claim_push_batch(100, array[current_setting('test.r1')::uuid])), 0,
  'an excluded row is not claimed');
select results_eq($$ select id from private.claim_push_batch(100) $$, $$ values (current_setting('test.r1')::uuid) $$,
  'without the exclusion it is');

-- Limit: never more than 100 at once.
insert into public.notifications (user_id, group_id, type, push_status, params)
select tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'overtaken', 'pending', '{"group_name": "Hikers"}'
from pg_catalog.generate_series(1, 101);
select is((select count(*)::integer from private.claim_push_batch(500)), 100, 'a claim returns at most 100 rows');
select is((select count(*)::integer from private.claim_push_batch(null)), 1, 'a null limit means 100 (the 1 left)');
delete from public.notifications where id not in (
  current_setting('test.r1')::uuid, current_setting('test.r2')::uuid, current_setting('test.r3')::uuid,
  current_setting('test.r4')::uuid, current_setting('test.r5')::uuid);

-- ===== finish_push =====
-- r1, r2, r3 are all sending (claimed at 12:06).
select is(private.finish_push(current_setting('test.r1')::uuid, 'sent'), 'sent', 'sent returns sent');
select results_eq(
  $$ select push_status, pushed_at, push_attempts from public.notifications where id = current_setting('test.r1')::uuid $$,
  $$ values ('sent'::text, '2027-03-01 12:06:00+00'::timestamptz, 0) $$,
  'a sent row has pushed_at now and no extra attempt'
);
select is(private.finish_push(current_setting('test.r3')::uuid, 'skipped'), 'skipped', 'skipped returns skipped');
select is(private.finish_push(current_setting('test.r3')::uuid, 'sent'), null,
  'a row that is no longer sending is left alone (null)');
select is((select push_status from public.notifications where id = current_setting('test.r3')::uuid), 'skipped',
  'and keeps its status');

select is(private.finish_push(current_setting('test.r2')::uuid, 'retry'), 'pending', 'a first retry goes back to pending');
select is((select push_attempts from public.notifications where id = current_setting('test.r2')::uuid), 1, 'with 1 attempt');
select private.claim_push_batch(100);
select is(private.finish_push(current_setting('test.r2')::uuid, 'retry'), 'pending', 'a second retry goes back to pending');
select private.claim_push_batch(100);
select is(private.finish_push(current_setting('test.r2')::uuid, 'retry'), 'failed', 'the third failure makes it failed');
select results_eq(
  $$ select push_status, push_attempts, pushed_at from public.notifications where id = current_setting('test.r2')::uuid $$,
  $$ values ('failed'::text, 3, null::timestamptz) $$,
  'a failed row has 3 attempts and no pushed_at'
);
select is((select count(*)::integer from private.claim_push_batch(100)), 0, 'a failed row is never claimed again');
select throws_ok($$ select private.finish_push(current_setting('test.r2')::uuid, 'done') $$,
  'P0001', 'invalid_outcome', 'an unknown outcome is refused');

-- Gone subscriptions: only the row's own recipient's are deleted.
alter table public.push_subscriptions disable trigger push_subscriptions_seen;
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
values (tests.get_supabase_uid('bob'), 'https://fcm.googleapis.com/fcm/send/bob', 'pb', 'kb');
alter table public.push_subscriptions enable trigger push_subscriptions_seen;
update public.notifications set push_status = 'sending', push_claimed_at = now() where id = current_setting('test.r1')::uuid;
select is(
  private.finish_push(current_setting('test.r1')::uuid, 'skipped', array[
    (select id from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/a12'),
    (select id from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/bob')]),
  'skipped', 'finish with gone subscriptions'
);
select ok(
  not exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/a12')
  and exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/bob')
  and (select count(*) from public.push_subscriptions where user_id = tests.get_supabase_uid('alice')) = 11,
  'it deletes the recipient''s gone subscription and never another user''s'
);

-- ===== ping_push_send =====
create function pg_temp.calls() returns integer language sql as $$
  select count(*)::integer from net.http_request_queue where url = 'https://xyz.supabase.co/functions/v1/push-send'
$$;
select pg_catalog.set_config('test.calls', pg_temp.calls()::text, true);
select is(private.ping_push_send(), null::bigint, 'with nothing pending the ping returns null');
select is(pg_temp.calls(), current_setting('test.calls')::integer, 'and sends nothing');

update public.notifications set push_status = 'pending', created_at = now() - interval '25 hours'
where id = current_setting('test.r3')::uuid;
select is(private.ping_push_send(), null::bigint, 'a pending row older than 24 hours does not ping');

update public.notifications set created_at = now() - interval '1 minute' where id = current_setting('test.r3')::uuid;
select ok(private.ping_push_send() is not null, 'a fresh pending row pings');
select results_eq(
  $$ select headers ->> 'x-proofy-secret' from net.http_request_queue
     where url = 'https://xyz.supabase.co/functions/v1/push-send' order by id desc limit 1 $$,
  $$ select s.decrypted_secret collate "default" from vault.decrypted_secrets s where s.name = 'push_send_secret' $$,
  'one POST to the stored URL, with the Vault secret in x-proofy-secret'
);
select is(
  (select timeout_milliseconds from net.http_request_queue
   where url = 'https://xyz.supabase.co/functions/v1/push-send' order by id desc limit 1),
  120000, 'with a 120 s pg_net timeout'
);

update public.notifications set push_status = 'sending', push_claimed_at = now() - interval '2 minutes'
where id = current_setting('test.r3')::uuid;
select is(private.ping_push_send(), null::bigint, 'a row a live run holds (claimed 2 minutes ago) does not ping');
update public.notifications set push_claimed_at = now() - interval '6 minutes' where id = current_setting('test.r3')::uuid;
select ok(private.ping_push_send() is not null, 'a stale sending row (claimed 6 minutes ago) pings');

select vault.update_secret(
  (select s.id from vault.decrypted_secrets s where s.name = 'push_send_url'), new_name => 'push_send_url_off');
select pg_catalog.set_config('test.calls', pg_temp.calls()::text, true);
select is(private.ping_push_send(), null::bigint, 'without push_send_url in Vault the ping returns null');
select is(pg_temp.calls(), current_setting('test.calls')::integer, 'and sends nothing');
select private.set_push_send_url('https://xyz.supabase.co/functions/v1/push-send');
update public.notifications set push_status = 'pending', push_wanted = false where id = current_setting('test.r3')::uuid;
select is(private.ping_push_send(), null::bigint, 'a pending row with push_wanted false does not ping');
update public.notifications set push_wanted = true where id = current_setting('test.r3')::uuid;

-- ===== The tick runs the ping =====
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));
select pg_catalog.set_config('test.calls', pg_temp.calls()::text, true);
select lives_ok($$ select private.tick() $$, 'the tick runs');
select is(pg_temp.calls(), current_setting('test.calls')::integer + 1, 'and pings push-send once for the waiting row');

-- A ping that raises never blocks the heartbeat (a warning, not a step error).
alter function private.tick_step_8_heartbeat(smallint, text, timestamptz) set search_path = test_overrides, pg_catalog;
select tests.freeze_time('2027-03-01 12:07:00+00');
create or replace function private.ping_push_send()
returns bigint language plpgsql set search_path = '' as $$
begin
  raise exception 'pg_net is gone';
end;
$$;
select lives_ok($$ select private.tick() $$, 'the tick survives a ping that raises');
select results_eq(
  $$ select last_run_at, last_error_step from public.heartbeat $$,
  $$ values ('2027-03-01 12:07:00+00'::timestamptz, null::smallint) $$,
  'and still writes the heartbeat, with no step error'
);

select * from finish();
rollback;
