-- Notifications (Story 6.2): table shape, checks, indexes, trigger, RLS, grants per role, the
-- producer helper (dedupe), mark_notification_read, tick step 7 retention and the tick running it.
begin;
select plan(68);

select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');
select tests.create_supabase_user('carol');

-- ===== Shape =====
select has_table('public', 'notifications', 'table public.notifications exists');
select columns_are('public', 'notifications',
  array['id', 'user_id', 'group_id', 'type', 'target_kind', 'target_id', 'week_start', 'session_id',
        'reminder_id', 'params', 'dedupe_key', 'read_at', 'push_wanted', 'push_status',
        'push_attempts', 'push_claimed_at', 'pushed_at', 'created_at', 'updated_at'],
  'notifications has the story''s columns');
select col_is_pk('public', 'notifications', 'id', 'notifications.id is the primary key');
select col_has_default('public', 'notifications', 'id', 'notifications.id has a default');
select col_not_null('public', 'notifications', 'user_id', 'user_id is not null');
select col_not_null('public', 'notifications', 'group_id', 'group_id is not null');
select col_not_null('public', 'notifications', 'type', 'type is not null');
select col_not_null('public', 'notifications', 'params', 'params is not null');
select is(
  (select pg_catalog.pg_get_expr(d.adbin, d.adrelid) from pg_catalog.pg_attrdef d
   join pg_catalog.pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = 'public.notifications'::regclass and a.attname = 'params'),
  '''{}''::jsonb', 'params defaults to {}');
select col_default_is('public', 'notifications', 'push_wanted', 'true', 'push_wanted defaults to true');
select col_default_is('public', 'notifications', 'push_attempts', '0', 'push_attempts defaults to 0');
select col_is_null('public', 'notifications', 'push_status', 'push_status is nullable');
select col_is_null('public', 'notifications', 'reminder_id', 'reminder_id is nullable');
select fk_ok('public', 'notifications', 'user_id', 'auth', 'users', 'id', 'notifications.user_id references auth.users');
select fk_ok('public', 'notifications', 'group_id', 'public', 'groups', 'id', 'notifications.group_id references groups');
select fk_ok('public', 'notifications', 'session_id', 'public', 'sessions', 'id', 'notifications.session_id references sessions');
select is(
  (select pg_catalog.array_agg(a.attname::text || ':' || c.confdeltype::text order by a.attname::text collate "C")
   from pg_catalog.pg_constraint c
   join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.conrelid = 'public.notifications'::regclass and c.contype = 'f'),
  array['group_id:c', 'reminder_id:n', 'session_id:n', 'user_id:c'],
  'user_id and group_id cascade on delete; session_id and reminder_id (Story 6.4) are set null'
);
select is(
  (select pg_catalog.array_agg(c.conname::text order by c.conname::text collate "C")
   from pg_catalog.pg_constraint c
   where c.conrelid = 'public.notifications'::regclass and c.contype = 'c'),
  array['notifications_dedupe_key_check', 'notifications_params_check', 'notifications_push_attempts_check',
        'notifications_push_status_check', 'notifications_target_check', 'notifications_target_kind_check',
        'notifications_type_check']::name[]::text[],
  'notifications has the story''s check constraints'
);
select ok(
  exists (select 1 from pg_catalog.pg_constraint c
          where c.conrelid = 'public.notifications'::regclass
            and c.conname = 'notifications_dedupe_key_key' and c.contype = 'u'),
  'dedupe_key is unique (notifications_dedupe_key_key)'
);
select has_index('public', 'notifications', 'notifications_user_created_idx',
  array['user_id', 'created_at', 'id'], 'index on (user_id, created_at desc, id desc)');
select ok(
  (select pg_catalog.pg_get_indexdef(i.indexrelid) like '%(created_at)%WHERE%pending%sending%'
   from pg_catalog.pg_index i
   where i.indexrelid = 'public.notifications_push_pending_idx'::regclass),
  'partial index notifications_push_pending_idx on created_at for pending and sending rows'
);
select has_index('public', 'notifications', 'notifications_created_at_idx', array['created_at'],
  'index on created_at for the prune');
select has_trigger('public', 'notifications', 'notifications_set_updated_at', 'notifications has the updated_at trigger');
select tests.rls_enabled('public', 'notifications');
select policies_are('public', 'notifications', array['notifications_select_own'],
  'notifications has exactly the one own-row select policy');

-- ===== Functions =====
select ok(
  not (select p.prosecdef from pg_catalog.pg_proc p
       where p.oid = 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)'::regprocedure)
  and (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'public.mark_notification_read(uuid)'::regprocedure),
  'queue_notification is security invoker; mark_notification_read is security definer'
);
select ok(
  (select bool_and('search_path=""' = any (p.proconfig)) from pg_catalog.pg_proc p
   where p.oid in ('private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)'::regprocedure,
                   'public.mark_notification_read(uuid)'::regprocedure,
                   'private.tick_step_7_retention()'::regprocedure,
                   'private.tick()'::regprocedure)),
  'the new functions and the tick pin search_path to empty'
);
select ok(
  (select pg_catalog.strpos(p.prosrc, 'private.lock_due_weeks()') > 0
          and pg_catalog.strpos(p.prosrc, 'private.lock_due_weeks()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_7_retention()')
          and pg_catalog.strpos(p.prosrc, 'private.tick_step_7_retention()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_8_heartbeat(')
   from pg_catalog.pg_proc p where p.oid = 'private.tick()'::regprocedure),
  'tick calls step 7 after the step 5 slot and before the heartbeat'
);

-- ===== Grants per role =====
select ok(has_table_privilege('authenticated', 'public.notifications', 'SELECT'), 'authenticated: SELECT on notifications');
select ok(
  not has_table_privilege('authenticated', 'public.notifications', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('authenticated', 'public.notifications', 'INSERT, UPDATE, REFERENCES'),
  'authenticated: no INSERT, UPDATE, DELETE or other write privilege on notifications'
);
select ok(
  not has_table_privilege('anon', 'public.notifications', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_any_column_privilege('anon', 'public.notifications', 'SELECT, INSERT, UPDATE, REFERENCES'),
  'anon: no privileges on notifications'
);
select ok(
  not has_function_privilege('authenticated', 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('public', 'private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)', 'EXECUTE'),
  'no client role can execute private.queue_notification'
);
select ok(
  not has_function_privilege('authenticated', 'private.tick_step_7_retention()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.tick_step_7_retention()', 'EXECUTE')
  and not has_function_privilege('public', 'private.tick_step_7_retention()', 'EXECUTE'),
  'no client role can execute private.tick_step_7_retention'
);
select ok(has_function_privilege('authenticated', 'public.mark_notification_read(uuid)', 'EXECUTE'),
  'authenticated can execute mark_notification_read');
select ok(
  not has_function_privilege('anon', 'public.mark_notification_read(uuid)', 'EXECUTE')
  and not has_function_privilege('public', 'public.mark_notification_read(uuid)', 'EXECUTE'),
  'anon and PUBLIC cannot execute mark_notification_read'
);

-- ===== Fixtures: alice's group Hikers, bob joins =====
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

-- ===== private.queue_notification =====
reset role;
select pg_catalog.set_config('test.n1', private.queue_notification(
  tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge', null, null, null, null, null,
  '{"group_name": "Hikers", "activity_name": "Run"}'::jsonb, 'nudge:a:1')::text, true);
select ok(current_setting('test.n1') <> '', 'the helper returns the new row''s id');
select results_eq(
  $$ select user_id, type, push_wanted, push_status, push_attempts, read_at is null, params ->> 'activity_name'
     from public.notifications where id = current_setting('test.n1')::uuid $$,
  $$ values (tests.get_supabase_uid('alice'), 'nudge'::text, true, 'pending'::text, 0, true, 'Run'::text) $$,
  'the helper writes a pending, unread push row with its params'
);
select is(
  private.queue_notification(
    tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge', null, null, null, null, null,
    '{"group_name": "Hikers"}'::jsonb, 'nudge:a:1'),
  null::uuid, 'a repeated dedupe_key returns null'
);
select is(
  (select count(*)::integer from public.notifications where dedupe_key = 'nudge:a:1'),
  1, 'and leaves one row'
);
select pg_catalog.set_config('test.n2', private.queue_notification(
  tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'votes_to_cast', 'challenge',
  gen_random_uuid(), null, null, null, null, null)::text, true);
select pg_catalog.set_config('test.n3', private.queue_notification(
  tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'weekly_winner', 'week',
  null, '2026-11-30', null, null, '{"group_name": "Hikers", "winner_count": 1}'::jsonb, null)::text, true);
select ok(
  current_setting('test.n2') <> '' and current_setting('test.n3') <> '',
  'null dedupe keys allow several rows'
);
select is(
  (select params from public.notifications where id = current_setting('test.n2')::uuid),
  '{}'::jsonb, 'null params are stored as {}'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'nudge', null, null, null, null, null, '{"caption": "hi"}'::jsonb, null) $$,
  '23514', null, 'params with a caption key are refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'nudge', null, null, null, null, null, '{"group_name": "Hikers", "url": "/today"}'::jsonb, null) $$,
  '23514', null, 'params with a url key are refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'nudge', null, null, null, null, null, '["a"]'::jsonb, null) $$,
  '23514', null, 'params that are not an object are refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'votes_to_cast', 'challenge', null, null, null, null, null, null) $$,
  '23514', null, 'a challenge target without an id is refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'weekly_winner', 'week', gen_random_uuid(), '2026-11-30', null, null, null, null) $$,
  '23514', null, 'a week target with an id is refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'weekly_winner', 'week', null, null, null, null, null, null) $$,
  '23514', null, 'a week target without week_start is refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'nudge', null, gen_random_uuid(), null, null, null, null, null) $$,
  '23514', null, 'a target id without a target kind is refused'
);
select throws_ok(
  $$ select private.queue_notification(tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid,
       'miss', null, null, null, null, null, null, null) $$,
  '23514', null, 'an unknown type is refused'
);

-- bob's row, then his membership ends.
select pg_catalog.set_config('test.nb', private.queue_notification(
  tests.get_supabase_uid('bob'), current_setting('test.g1')::uuid, 'overtaken', null, null, null, null, null,
  '{"group_name": "Hikers", "passer_name": "Alice"}'::jsonb, null)::text, true);
update public.memberships set ended_at = now(), end_reason = 'left'
where group_id = current_setting('test.g1')::uuid and user_id = tests.get_supabase_uid('bob');

-- ===== Reads =====
select tests.authenticate_as('alice');
select is(
  (select pg_catalog.array_agg(id order by id) from public.notifications),
  (select pg_catalog.array_agg(v order by v) from pg_catalog.unnest(array[
     current_setting('test.n1')::uuid, current_setting('test.n2')::uuid, current_setting('test.n3')::uuid]) v),
  'alice reads exactly her own rows'
);
select tests.authenticate_as('bob');
select results_eq(
  $$ select id from public.notifications $$,
  $$ values (current_setting('test.nb')::uuid) $$,
  'bob still reads his row after his membership ended'
);
select tests.authenticate_as('carol');
select is((select count(*)::integer from public.notifications), 0, 'another user sees no rows');

-- ===== Client writes refused =====
select tests.authenticate_as('alice');
select throws_ok(
  $$ insert into public.notifications (user_id, group_id, type)
     values (tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge') $$,
  '42501', null, 'a client insert is refused'
);
select throws_ok(
  $$ update public.notifications set read_at = now() where id = current_setting('test.n1')::uuid $$,
  '42501', null, 'a client update is refused'
);
select throws_ok(
  $$ delete from public.notifications where id = current_setting('test.n1')::uuid $$,
  '42501', null, 'a client delete is refused'
);
select tests.clear_authentication();
select throws_ok($$ select * from public.notifications $$, '42501', null, 'anon cannot read notifications');

-- ===== mark_notification_read =====
select tests.authenticate_as('alice');
select is(public.mark_notification_read(current_setting('test.n1')::uuid), now(),
  'marking her own row returns read_at');
select is((select read_at from public.notifications where id = current_setting('test.n1')::uuid), now(),
  'and sets read_at');
reset role;
update public.notifications set read_at = '2026-01-01 00:00:00+00' where id = current_setting('test.n1')::uuid;
select tests.authenticate_as('alice');
select is(public.mark_notification_read(current_setting('test.n1')::uuid), '2026-01-01 00:00:00+00'::timestamptz,
  'a second call keeps the first read_at');
select tests.authenticate_as('carol');
select throws_ok(
  $$ select public.mark_notification_read(current_setting('test.n2')::uuid) $$,
  'P0001', 'not_found', 'another user''s row raises not_found'
);
select throws_ok(
  $$ select public.mark_notification_read(gen_random_uuid()) $$,
  'P0001', 'not_found', 'a missing id raises not_found'
);
select tests.clear_authentication();
select throws_ok(
  $$ select public.mark_notification_read(current_setting('test.n2')::uuid) $$,
  '42501', null, 'anon cannot mark a notification read'
);
reset role;
select is((select read_at from public.notifications where id = current_setting('test.n2')::uuid), null::timestamptz,
  'the other user''s and anon''s attempts left the row unread');

-- ===== Tick step 7: retention =====
alter function private.tick_step_7_retention() set search_path = test_overrides, pg_catalog;
alter function private.tick() set search_path = test_overrides, pg_catalog;
select tests.freeze_time('2027-02-01 12:00:00+00');

-- created_at came from the real clock; age every fixture row against the frozen one.
update public.notifications set created_at = '2027-02-01 12:00:00+00'::timestamptz - interval '1 day';
update public.notifications set created_at = '2027-02-01 12:00:00+00'::timestamptz - interval '31 days'
  where id = current_setting('test.n1')::uuid;
update public.notifications set created_at = '2027-02-01 12:00:00+00'::timestamptz - interval '29 days'
  where id = current_setting('test.n2')::uuid;
select is(private.tick_step_7_retention(), null, 'step 7 returns null');
select ok(
  not exists (select 1 from public.notifications where id = current_setting('test.n1')::uuid)
  and exists (select 1 from public.notifications where id = current_setting('test.n2')::uuid),
  'step 7 deletes a 31-day-old row and keeps a 29-day-old one'
);

update public.notifications set created_at = '2027-02-01 12:00:00+00'::timestamptz - interval '40 days'
  where id = current_setting('test.n2')::uuid;
update public.notifications set created_at = '2027-02-01 12:00:00+00'::timestamptz - interval '60 days'
  where id = current_setting('test.n3')::uuid;
select private.tick_step_7_retention();
select ok(
  not exists (select 1 from public.notifications
              where id in (current_setting('test.n2')::uuid, current_setting('test.n3')::uuid))
  and exists (select 1 from public.notifications where id = current_setting('test.nb')::uuid),
  'step 7 catches up: rows 40 and 60 days old both go in one run; a fresh row stays'
);

-- The tick runs step 7. This transaction holds the tick lock, so the real cron job returns at once.
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));
update public.notifications set created_at = '2027-02-01 12:00:00+00'::timestamptz - interval '31 days'
  where id = current_setting('test.nb')::uuid;
select lives_ok($$ select private.tick() $$, 'the tick runs');
select is((select count(*)::integer from public.notifications where id = current_setting('test.nb')::uuid),
  0, 'the tick''s step 7 deleted a 31-day-old row');

select * from finish();
rollback;
