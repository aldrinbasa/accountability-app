-- Notification settings (Story 6.8): notification_prefs shape, RLS (owner-only reads), grants per
-- role (AD-16), set_notification_pref (upsert, invalid_type, not_authenticated) and the redefined
-- private.queue_notification: every type enabled by default, nudge off writes no row, any other
-- type off writes a row with push_wanted false and no push status, re-enabled types push again,
-- reminders ignore prefs, and push-send never claims or pings an unwanted row.
begin;
select plan(51);

select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');

-- ===== Shape =====
select has_table('public', 'notification_prefs', 'table public.notification_prefs exists');
select columns_are('public', 'notification_prefs',
  array['user_id', 'type', 'enabled', 'created_at', 'updated_at'],
  'notification_prefs has the story''s columns');
select col_is_pk('public', 'notification_prefs', array['user_id', 'type'], 'primary key (user_id, type)');
select col_not_null('public', 'notification_prefs', 'enabled', 'enabled is not null');
select fk_ok('public', 'notification_prefs', 'user_id', 'auth', 'users', 'id', 'user_id references auth.users');
select is(
  (select c.confdeltype::text from pg_catalog.pg_constraint c
   where c.conrelid = 'public.notification_prefs'::regclass and c.contype = 'f'),
  'c', 'deleting the user deletes their prefs');
select has_trigger('public', 'notification_prefs', 'notification_prefs_set_updated_at',
  'notification_prefs has the updated_at trigger');
select tests.rls_enabled('public', 'notification_prefs');
select policies_are('public', 'notification_prefs', array['notification_prefs_select_own'],
  'notification_prefs has exactly the one owner select policy');
select throws_ok(
  $$ insert into public.notification_prefs (user_id, type, enabled)
     values (tests.get_supabase_uid('alice'), 'reminder', false) $$,
  '23514', null, 'the type check refuses reminder');
select ok(
  (select bool_and('search_path=""' = any (p.proconfig)) from pg_catalog.pg_proc p
   where p.oid in ('public.set_notification_pref(text, boolean)'::regprocedure,
                   'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)'::regprocedure)),
  'set_notification_pref and queue_notification pin search_path to empty');
select ok(
  (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'public.set_notification_pref(text, boolean)'::regprocedure)
  and not (select p.prosecdef from pg_catalog.pg_proc p
           where p.oid = 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)'::regprocedure),
  'set_notification_pref is security definer; queue_notification stays security invoker');

-- ===== Grants per role =====
select ok(has_table_privilege('authenticated', 'public.notification_prefs', 'SELECT'),
  'authenticated: SELECT on notification_prefs');
select ok(
  not has_table_privilege('authenticated', 'public.notification_prefs', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('authenticated', 'public.notification_prefs', 'INSERT, UPDATE, REFERENCES'),
  'authenticated: no write privilege on notification_prefs');
select ok(
  not has_table_privilege('anon', 'public.notification_prefs', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
  'anon: no privileges on notification_prefs');
select ok(
  has_function_privilege('authenticated', 'public.set_notification_pref(text, boolean)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.set_notification_pref(text, boolean)', 'EXECUTE')
  and not has_function_privilege('public', 'public.set_notification_pref(text, boolean)', 'EXECUTE'),
  'only authenticated can execute set_notification_pref');
select ok(
  not has_function_privilege('authenticated', 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('public', 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)', 'EXECUTE'),
  'no client role can execute private.queue_notification');

-- ===== set_notification_pref =====
select throws_ok($$ select public.set_notification_pref('nudge', false) $$,
  '42501', 'not_authenticated', 'without a session set_notification_pref raises not_authenticated');

select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select pg_catalog.set_config('test.g1', public.create_group('Prefs Crew')::text, true);
select pg_catalog.set_config('test.c1', (select code from public.create_invite(current_setting('test.g1')::uuid)), true);
select throws_ok($$ select public.set_notification_pref('reminder', false) $$,
  'P0001', 'invalid_type', 'reminder is not a pref type: invalid_type');
select throws_ok($$ select public.set_notification_pref('bogus', true) $$,
  'P0001', 'invalid_type', 'an unknown type raises invalid_type');
select throws_ok($$ select public.set_notification_pref(null, true) $$,
  'P0001', 'invalid_type', 'a null type raises invalid_type');
select is(public.set_notification_pref('nudge', false), false, 'nudge off saves and returns false');
select is(public.set_notification_pref('vote_results', false), false, 'vote_results off saves');
select is(public.set_notification_pref('vote_results', true), true, 'vote_results back on (upsert)');
select is(public.set_notification_pref('vote_results', false), false, 'vote_results off again');
select is(public.set_notification_pref('votes_to_cast', false), false, 'votes_to_cast off');
select is(public.set_notification_pref('overtaken', false), false, 'overtaken off');
select is(public.set_notification_pref('weekly_winner', false), false, 'weekly_winner off');
select results_eq(
  $$ select type, enabled from public.notification_prefs order by type collate "C" $$,
  $$ values ('nudge'::text, false), ('overtaken', false), ('vote_results', false),
            ('votes_to_cast', false), ('weekly_winner', false) $$,
  'alice reads her five rows, one per type');

select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select public.join_group(current_setting('test.c1'));
select is((select count(*)::integer from public.notification_prefs), 0, 'bob reads none of alice''s rows');
select throws_ok(
  $$ insert into public.notification_prefs (user_id, type, enabled) values (auth.uid(), 'nudge', false) $$,
  '42501', null, 'a direct insert is refused');
select throws_ok(
  $$ update public.notification_prefs set enabled = true $$,
  '42501', null, 'a direct update is refused');
select is(public.set_notification_pref('overtaken', true), true, 'bob saves an explicit on');
reset role;

select is(
  (select count(*)::integer from public.notification_prefs where user_id = tests.get_supabase_uid('alice')),
  5, 'bob''s writes never touched alice''s rows');

-- ===== queue_notification reads prefs =====
create function pg_temp.q(p_user text, p_type text, p_key text)
returns uuid language plpgsql as $$
begin
  return private.queue_notification(tests.get_supabase_uid(p_user), current_setting('test.g1')::uuid,
    p_type,
    case p_type when 'weekly_winner' then 'week' when 'vote_results' then 'checkin'
                when 'votes_to_cast' then 'challenge' end,
    case when p_type in ('vote_results', 'votes_to_cast') then gen_random_uuid() end,
    case when p_type = 'weekly_winner' then date '2027-02-22' end,
    null, null, '{"group_name": "Prefs Crew"}'::jsonb, p_key);
end;
$$;

-- bob: no rows, or explicitly on: everything pushes.
select ok(pg_temp.q('bob', 'nudge', 'nudge:bob') is not null, 'default: a nudge is written');
select results_eq(
  $$ select type, push_wanted, push_status from public.notifications
     where user_id = tests.get_supabase_uid('bob') order by type collate "C" $$,
  $$ values ('nudge'::text, true, 'pending'::text) $$,
  'default: the nudge is wanted and pending');
select pg_temp.q('bob', 'overtaken', 'overtaken:bob');
select pg_temp.q('bob', 'weekly_winner', 'winner:bob');
select is(
  (select count(*)::integer from public.notifications
   where user_id = tests.get_supabase_uid('bob') and push_wanted and push_status = 'pending'),
  3, 'default and explicit on: overtaken and weekly_winner are wanted and pending too');

-- alice: everything off.
select is(pg_temp.q('alice', 'nudge', 'nudge:alice'), null::uuid, 'nudge off: queue_notification returns null');
select is((select count(*)::integer from public.notifications
           where user_id = tests.get_supabase_uid('alice') and type = 'nudge'),
  0, 'nudge off: no nudge row at all');
select pg_temp.q('alice', 'votes_to_cast', 'votes:alice');
select pg_temp.q('alice', 'vote_results', 'result:alice');
select pg_temp.q('alice', 'overtaken', 'overtaken:alice');
select pg_temp.q('alice', 'weekly_winner', 'winner:alice');
select results_eq(
  $$ select type, push_wanted, push_status from public.notifications
     where user_id = tests.get_supabase_uid('alice') order by type collate "C" $$,
  $$ values ('overtaken'::text, false, null::text), ('vote_results', false, null),
            ('votes_to_cast', false, null), ('weekly_winner', false, null) $$,
  'other types off: rows are written for the bell, push_wanted false, no push status');
select is(pg_temp.q('alice', 'overtaken', 'overtaken:alice'), null::uuid,
  'a dedupe hit still writes nothing');

-- Reminders ignore prefs (no reminder pref exists; a row is always wanted).
select ok(
  private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
    'reminder', null, null, null, null, null, '{"group_name": "Prefs Crew"}'::jsonb, 'reminder:alice') is not null,
  'a reminder is written with everything else off');
select results_eq(
  $$ select push_wanted, push_status from public.notifications
     where user_id = tests.get_supabase_uid('alice') and type = 'reminder' $$,
  $$ values (true, 'pending'::text) $$,
  'the reminder is wanted and pending');

-- Re-enabled: pushes again.
select tests.authenticate_as('alice');
select public.set_notification_pref('nudge', true);
reset role;
select ok(pg_temp.q('alice', 'nudge', 'nudge:alice') is not null, 'nudge back on: the nudge is written');
select results_eq(
  $$ select push_wanted, push_status from public.notifications
     where user_id = tests.get_supabase_uid('alice') and type = 'nudge' $$,
  $$ values (true, 'pending'::text) $$,
  'nudge back on: wanted and pending');

-- A pref change leaves rows already queued alone; a null p_enabled counts as on.
select tests.authenticate_as('bob');
select public.set_notification_pref('overtaken', false);
select is(public.set_notification_pref('votes_to_cast', null), true, 'a null p_enabled saves on');
select is((select enabled from public.notification_prefs where type = 'votes_to_cast'), true,
  'the null call stored an enabled row');
reset role;
select results_eq(
  $$ select push_wanted, push_status from public.notifications
     where user_id = tests.get_supabase_uid('bob') and type = 'overtaken' $$,
  $$ values (true, 'pending'::text) $$,
  'switching overtaken off later leaves bob''s queued row wanted and pending');

-- ===== push-send skips unwanted rows =====
select is(
  (select count(*)::integer from private.claim_push_batch(100) c
   where c.id in (select n.id from public.notifications n where not n.push_wanted)),
  0, 'claim_push_batch never claims a push_wanted = false row');
select is(
  (select count(*)::integer from public.notifications where not push_wanted and push_status is not null),
  0, 'unwanted rows keep a null push status after a claim');
-- Only unwanted rows left pending: the ping stays quiet.
delete from public.notifications where push_wanted;
select private.set_push_send_url('https://xyz.supabase.co/functions/v1/push-send');
select is(private.ping_push_send(), null::bigint, 'with only unwanted rows the tick''s ping does not fire');

select * from finish();
rollback;
