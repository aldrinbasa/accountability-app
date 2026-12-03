-- Push subscriptions (Story 6.1): table shape, triggers, RLS, grants per role and own-row
-- insert, upsert, read, update and delete, with another user's rows out of reach.
begin;
select plan(58);

select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');

-- ===== Shape =====
select has_table('public', 'push_subscriptions', 'table public.push_subscriptions exists');
select col_is_pk('public', 'push_subscriptions', 'id', 'push_subscriptions.id is the primary key');
select col_type_is('public', 'push_subscriptions', 'id', 'uuid', 'push_subscriptions.id is uuid');
select col_has_default('public', 'push_subscriptions', 'id', 'push_subscriptions.id has a default');
select fk_ok('public', 'push_subscriptions', 'user_id', 'auth', 'users', 'id', 'push_subscriptions.user_id references auth.users');
select ok(
  (select c.confdeltype = 'c' from pg_catalog.pg_constraint c
   where c.conrelid = 'public.push_subscriptions'::regclass and c.contype = 'f'),
  'push_subscriptions.user_id cascades on auth.users delete'
);
select col_not_null('public', 'push_subscriptions', 'user_id', 'user_id is not null');
select col_default_is('public', 'push_subscriptions', 'user_id', 'auth.uid()', 'user_id defaults to auth.uid()');
select col_not_null('public', 'push_subscriptions', 'endpoint', 'endpoint is not null');
select ok(
  exists (select 1 from pg_catalog.pg_constraint c
          where c.conrelid = 'public.push_subscriptions'::regclass
            and c.conname = 'push_subscriptions_endpoint_key' and c.contype = 'u'),
  'endpoint is unique (push_subscriptions_endpoint_key)'
);
select col_not_null('public', 'push_subscriptions', 'p256dh', 'p256dh is not null');
select col_not_null('public', 'push_subscriptions', 'auth', 'auth is not null');
select col_is_null('public', 'push_subscriptions', 'user_agent', 'user_agent is nullable');
select col_not_null('public', 'push_subscriptions', 'last_seen_at', 'last_seen_at is not null');
select col_not_null('public', 'push_subscriptions', 'created_at', 'created_at is not null');
select col_not_null('public', 'push_subscriptions', 'updated_at', 'updated_at is not null');
select has_index('public', 'push_subscriptions', 'push_subscriptions_user_id_idx', 'push_subscriptions has an index on user_id');
select has_trigger('public', 'push_subscriptions', 'push_subscriptions_set_updated_at', 'push_subscriptions has the updated_at trigger');
select has_trigger('public', 'push_subscriptions', 'push_subscriptions_seen', 'push_subscriptions has the last_seen_at trigger');
select ok(
  not (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'private.push_subscription_seen()'::regprocedure),
  'private.push_subscription_seen() is security invoker'
);
select ok(
  (select 'search_path=""' = any (p.proconfig) from pg_catalog.pg_proc p where p.oid = 'private.push_subscription_seen()'::regprocedure),
  'private.push_subscription_seen() pins search_path to empty'
);
select tests.rls_enabled('public', 'push_subscriptions');
select policies_are(
  'public', 'push_subscriptions',
  array['push_subscriptions_select_own', 'push_subscriptions_insert_own',
        'push_subscriptions_update_own', 'push_subscriptions_delete_own'],
  'push_subscriptions has exactly the four own-row policies'
);

-- ===== Grants per role =====
select ok(has_table_privilege('authenticated', 'public.push_subscriptions', 'SELECT'), 'authenticated: SELECT on push_subscriptions');
select ok(has_table_privilege('authenticated', 'public.push_subscriptions', 'DELETE'), 'authenticated: DELETE on push_subscriptions');
select ok(not has_table_privilege('authenticated', 'public.push_subscriptions', 'INSERT'), 'authenticated: no table-wide INSERT');
select ok(not has_table_privilege('authenticated', 'public.push_subscriptions', 'UPDATE'), 'authenticated: no table-wide UPDATE');
select ok(not has_table_privilege('authenticated', 'public.push_subscriptions', 'TRUNCATE, REFERENCES, TRIGGER'), 'authenticated: no TRUNCATE/REFERENCES/TRIGGER');
select is(
  (select pg_catalog.array_agg(a.attname::text collate "C" order by a.attname::text collate "C")
   from pg_catalog.pg_attribute a
   where a.attrelid = 'public.push_subscriptions'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', 'public.push_subscriptions', a.attname, 'INSERT')),
  array['auth', 'endpoint', 'p256dh', 'user_agent']::text[],
  'authenticated may INSERT exactly endpoint, p256dh, auth, user_agent'
);
select is(
  (select pg_catalog.array_agg(a.attname::text collate "C" order by a.attname::text collate "C")
   from pg_catalog.pg_attribute a
   where a.attrelid = 'public.push_subscriptions'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', 'public.push_subscriptions', a.attname, 'UPDATE')),
  array['auth', 'endpoint', 'p256dh', 'user_agent']::text[],
  'authenticated may UPDATE exactly endpoint, p256dh, auth, user_agent'
);
select ok(not has_column_privilege('authenticated', 'public.push_subscriptions', 'user_id', 'INSERT'), 'authenticated: no INSERT on user_id');
select ok(not has_column_privilege('authenticated', 'public.push_subscriptions', 'user_id', 'UPDATE'), 'authenticated: no UPDATE on user_id');
select ok(not has_column_privilege('authenticated', 'public.push_subscriptions', 'last_seen_at', 'INSERT'), 'authenticated: no INSERT on last_seen_at');
select ok(not has_column_privilege('authenticated', 'public.push_subscriptions', 'last_seen_at', 'UPDATE'), 'authenticated: no UPDATE on last_seen_at');
select ok(
  not has_table_privilege('anon', 'public.push_subscriptions', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
  'anon: no privileges on push_subscriptions'
);
select ok(
  not has_any_column_privilege('anon', 'public.push_subscriptions', 'SELECT, INSERT, UPDATE, REFERENCES'),
  'anon: no column privileges on push_subscriptions'
);
select ok(
  not has_function_privilege('authenticated', 'private.push_subscription_seen()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.push_subscription_seen()', 'EXECUTE')
  and not has_function_privilege('public', 'private.push_subscription_seen()', 'EXECUTE'),
  'no client role can execute private.push_subscription_seen()'
);

-- ===== Own rows (alice) =====
select tests.authenticate_as('alice');

select lives_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth, user_agent)
     values ('https://push.example.com/alice-1', 'key-1', 'auth-1', 'UA-1') $$,
  'a member inserts their own subscription without naming user_id'
);
select results_eq(
  $$ select user_id, endpoint from public.push_subscriptions $$,
  $$ values (tests.get_supabase_uid('alice'), 'https://push.example.com/alice-1'::text) $$,
  'user_id defaults to the caller and the member reads their own row'
);

-- Age the row as postgres (the seen trigger would restamp it, so it is off for this one update).
reset role;
alter table public.push_subscriptions disable trigger push_subscriptions_seen;
alter table public.push_subscriptions disable trigger push_subscriptions_set_updated_at;
update public.push_subscriptions
  set last_seen_at = '2026-01-01T00:00:00Z', updated_at = '2026-01-01T00:00:00Z'
  where endpoint = 'https://push.example.com/alice-1';
alter table public.push_subscriptions enable trigger push_subscriptions_seen;
alter table public.push_subscriptions enable trigger push_subscriptions_set_updated_at;
select tests.authenticate_as('alice');

select lives_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth, user_agent)
     values ('https://push.example.com/alice-1', 'key-2', 'auth-2', 'UA-2')
     on conflict (endpoint) do update
       set p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent $$,
  'an upsert on the member''s own endpoint succeeds'
);
select results_eq(
  $$ select p256dh, auth, user_agent,
            last_seen_at > '2026-01-01T00:00:00Z'::timestamptz,
            updated_at > '2026-01-01T00:00:00Z'::timestamptz
     from public.push_subscriptions $$,
  $$ values ('key-2'::text, 'auth-2'::text, 'UA-2'::text, true, true) $$,
  'the upsert changes the keys in the one row and refreshes last_seen_at and updated_at'
);

select throws_ok(
  $$ insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
     values (tests.get_supabase_uid('alice'), 'https://push.example.com/alice-2', 'k', 'a') $$,
  '42501', null,
  'an insert naming user_id is refused'
);
select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth, last_seen_at)
     values ('https://push.example.com/alice-3', 'k', 'a', '2030-01-01T00:00:00Z') $$,
  '42501', null,
  'an insert naming last_seen_at is refused'
);
select throws_ok(
  $$ update public.push_subscriptions set user_id = tests.get_supabase_uid('bob')
     where endpoint = 'https://push.example.com/alice-1' $$,
  '42501', null,
  'an update of user_id is refused'
);
select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('http://push.example.com/alice-4', 'k', 'a') $$,
  '23514', null,
  'the endpoint check refuses an http:// endpoint'
);
select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('https://push.example.com/alice-5', '', 'a') $$,
  '23514', null,
  'an empty p256dh is refused'
);
select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('https://push.example.com/' || pg_catalog.repeat('x', 2048), 'k', 'a') $$,
  '23514', null,
  'an endpoint over 2048 characters is refused'
);

-- ===== Another user's rows (bob) =====
select tests.authenticate_as('bob');

select lives_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('https://push.example.com/bob-1', 'bkey', 'bauth') $$,
  'bob inserts his own subscription'
);
select results_eq(
  $$ select user_id, endpoint from public.push_subscriptions $$,
  $$ values (tests.get_supabase_uid('bob'), 'https://push.example.com/bob-1'::text) $$,
  'bob reads only his own row, not alice''s'
);

with u as (
  update public.push_subscriptions set p256dh = 'hacked'
  where endpoint = 'https://push.example.com/alice-1'
  returning 1
)
select is((select count(*)::integer from u), 0, 'an update of another user''s row affects 0 rows');

with d as (
  delete from public.push_subscriptions
  where endpoint = 'https://push.example.com/alice-1'
  returning 1
)
select is((select count(*)::integer from d), 0, 'a delete of another user''s row affects 0 rows');

select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('https://push.example.com/alice-1', 'bkey', 'bauth') $$,
  '23505', null,
  'a plain insert of another user''s endpoint raises a unique violation'
);
select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('https://push.example.com/alice-1', 'bkey', 'bauth')
     on conflict (endpoint) do update
       set p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent $$,
  '42501', null,
  'an upsert onto another user''s endpoint is refused'
);

with d as (
  delete from public.push_subscriptions
  where endpoint = 'https://push.example.com/bob-1'
  returning 1
)
select is((select count(*)::integer from d), 1, 'bob deletes his own row');

-- ===== anon =====
select tests.clear_authentication();
select throws_ok(
  $$ select * from public.push_subscriptions $$,
  '42501', null,
  'anon cannot read push_subscriptions'
);
select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth)
     values ('https://push.example.com/anon-1', 'k', 'a') $$,
  '42501', null,
  'anon cannot insert into push_subscriptions'
);

-- ===== Results seen by the owner of the data =====
reset role;
select results_eq(
  $$ select user_id, p256dh, auth, user_agent from public.push_subscriptions
     where endpoint = 'https://push.example.com/alice-1' $$,
  $$ values (tests.get_supabase_uid('alice'), 'key-2'::text, 'auth-2'::text, 'UA-2'::text) $$,
  'alice''s row is unchanged by bob''s update, delete and upsert'
);
select is(
  (select count(*)::integer from public.push_subscriptions where user_id = tests.get_supabase_uid('bob')),
  0, 'bob''s own delete removed his row'
);

select * from finish();
rollback;
