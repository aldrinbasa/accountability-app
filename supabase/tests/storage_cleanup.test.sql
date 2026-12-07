-- Storage clean-up and photo retention (Story 7.1): private.storage_deletions (shape, RLS, no client
-- access), the Vault secret and URL, retention at 90 days (boundary, idempotent, batch of 500 and
-- catch-up), orphans at 7 days (checkins without a row, avatars that are not current), group
-- deletion queueing, claim_storage_deletions (limit, lease, skip done and exhausted rows),
-- finish_storage_deletion (done, backoff, stop after 10 attempts), ping_storage_cleanup (only when
-- rows are due) and the tick running it; grants per role.
begin;
select plan(86);

-- ===== The queue table =====
select has_table('private', 'storage_deletions', 'private.storage_deletions exists');
select columns_are('private', 'storage_deletions',
  array['id', 'bucket', 'path', 'reason', 'queued_at', 'done_at', 'attempts', 'last_error', 'next_attempt_at',
        'kind', 'user_id'],
  'storage_deletions has the story''s columns (kind and user_id from Story 7.2)');
select col_is_pk('private', 'storage_deletions', 'id', 'id is the primary key');
select col_default_is('private', 'storage_deletions', 'attempts', '0', 'attempts defaults to 0');
select ok(
  exists (
    select 1 from pg_catalog.pg_constraint c
    where c.conrelid = 'private.storage_deletions'::regclass
      and c.contype = 'u'
      and (select pg_catalog.array_agg(a.attname::text order by a.attname)
           from pg_catalog.pg_attribute a
           where a.attrelid = c.conrelid and a.attnum = any (c.conkey)) = array['bucket', 'path']),
  'a unique key on (bucket, path): a path is never queued twice'
);
select throws_ok(
  $$ insert into private.storage_deletions (bucket, path, reason) values ('checkins', 'x', 'expired') $$,
  '23514', null, 'reason is limited to retention_1080, orphan and group_deleted'
);
select ok(
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = 'private.storage_deletions'::regclass)
  and not exists (select 1 from pg_catalog.pg_policies p
                  where p.schemaname = 'private' and p.tablename = 'storage_deletions'),
  'RLS is on with no policies'
);
select ok(
  not has_table_privilege('authenticated', 'private.storage_deletions', 'SELECT')
  and not has_table_privilege('authenticated', 'private.storage_deletions', 'INSERT')
  and not has_table_privilege('authenticated', 'private.storage_deletions', 'UPDATE')
  and not has_table_privilege('authenticated', 'private.storage_deletions', 'DELETE')
  and not has_table_privilege('anon', 'private.storage_deletions', 'SELECT')
  and not has_table_privilege('anon', 'private.storage_deletions', 'INSERT'),
  'no table privilege for authenticated or anon'
);
select has_column('public', 'checkins', 'full_pruned_at', 'checkins keeps Story 3.2''s full_pruned_at (no new column)');
select has_index('public', 'checkins', 'checkins_unpruned_captured_at_idx', 'retention has its partial index');

-- ===== Functions and grants =====
select ok(
  not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid in ('private.storage_cleanup_secret_ok(text)'::regprocedure,
                    'private.set_storage_cleanup_url(text)'::regprocedure,
                    'private.enqueue_retention_deletions()'::regprocedure,
                    'private.enqueue_orphan_deletions()'::regprocedure,
                    'private.enqueue_group_deletions(uuid)'::regprocedure,
                    'private.claim_storage_deletions(integer)'::regprocedure,
                    'private.finish_storage_deletion(uuid, text)'::regprocedure,
                    'private.ping_storage_cleanup()'::regprocedure)
      and (p.prosecdef or not (p.proconfig @> array['search_path=""']))),
  'the eight functions are security invoker with an empty search_path'
);
select ok(
  not exists (
    select 1
    from (values ('private.storage_cleanup_secret_ok(text)'), ('private.set_storage_cleanup_url(text)'),
                 ('private.enqueue_retention_deletions()'), ('private.enqueue_orphan_deletions()'),
                 ('private.enqueue_group_deletions(uuid)'), ('private.claim_storage_deletions(integer)'),
                 ('private.finish_storage_deletion(uuid, text)'), ('private.ping_storage_cleanup()'),
                 ('private.tick_step_7_retention()'), ('private.end_membership(uuid, text)'),
                 ('private.tick()')) f(sig)
    cross join (values ('authenticated'), ('anon'), ('public')) r(role)
    where has_function_privilege(r.role, f.sig, 'EXECUTE')),
  'authenticated, anon and PUBLIC cannot execute any of them'
);
select ok(
  (select pg_catalog.strpos(p.prosrc, 'private.ping_push_send()') > 0
          and pg_catalog.strpos(p.prosrc, 'private.ping_push_send()')
              < pg_catalog.strpos(p.prosrc, 'private.ping_storage_cleanup()')
          and pg_catalog.strpos(p.prosrc, 'private.ping_storage_cleanup()')
              < pg_catalog.strpos(p.prosrc, 'private.tick_step_8_heartbeat(')
   from pg_catalog.pg_proc p where p.oid = 'private.tick()'::regprocedure),
  'the tick pings storage-cleanup after the push ping and before the heartbeat'
);

-- ===== The secret and the URL =====
select ok(
  (select s.decrypted_secret ~ '^[0-9a-f]{64}$' from vault.decrypted_secrets s where s.name = 'storage_cleanup_secret'),
  'the migration created storage_cleanup_secret in Vault: 64 lowercase hex characters'
);
select ok(
  private.storage_cleanup_secret_ok((select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'storage_cleanup_secret')),
  'storage_cleanup_secret_ok accepts the Vault secret'
);
select ok(
  not private.storage_cleanup_secret_ok('nope')
  and not private.storage_cleanup_secret_ok(null)
  and not private.storage_cleanup_secret_ok('')
  and not private.storage_cleanup_secret_ok((select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'push_send_secret')),
  'it refuses a wrong, null or empty secret and push-send''s secret'
);
select private.set_storage_cleanup_url('https://abc.supabase.co/functions/v1/storage-cleanup');
select private.set_storage_cleanup_url('https://xyz.supabase.co/functions/v1/storage-cleanup');
select results_eq(
  $$ select s.decrypted_secret collate "default" from vault.decrypted_secrets s where s.name = 'storage_cleanup_url' $$,
  $$ values ('https://xyz.supabase.co/functions/v1/storage-cleanup'::text) $$,
  'set_storage_cleanup_url stores the URL, a second call replaces it'
);
select throws_ok($$ select private.set_storage_cleanup_url('https://xyz.supabase.co/functions/v1/push-send') $$,
  'P0001', 'invalid_storage_cleanup_url', 'a URL for another function is refused');

-- ===== Fixtures =====
select tests.create_supabase_user('alice');
select tests.create_supabase_user('bob');
select tests.create_supabase_user('carol');
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select pg_catalog.set_config('test.g1', public.create_group('Crew')::text, true);
select tests.authenticate_as('bob');
select public.save_profile('Bob', 'UTC');
select tests.authenticate_as('carol');
select public.save_profile('Carol', 'UTC');
select pg_catalog.set_config('test.g2', public.create_group('Solo')::text, true);
reset role;

alter function private.enqueue_retention_deletions() set search_path = test_overrides, pg_catalog;
alter function private.enqueue_orphan_deletions() set search_path = test_overrides, pg_catalog;
alter function private.claim_storage_deletions(integer) set search_path = test_overrides, pg_catalog;
alter function private.finish_storage_deletion(uuid, text) set search_path = test_overrides, pg_catalog;
alter function private.ping_storage_cleanup() set search_path = test_overrides, pg_catalog;
alter function private.tick_step_7_retention() set search_path = test_overrides, pg_catalog;
alter function private.tick() set search_path = test_overrides, pg_catalog;
select tests.freeze_time('2027-06-01 12:00:00+00');
-- Nothing queued before this file's own rows (other test files roll back).
delete from private.storage_deletions;
-- Check-ins that existed before this file (a restored copy of real data, daily-ops restore check) count
-- as already pruned, so retention sees only this file's rows.
update public.checkins set full_pruned_at = captured_at where full_pruned_at is null;
-- Their Storage objects count as brand new, so the orphan sweep sees only this file's objects.
update storage.objects set created_at = '2027-06-01 12:00:00+00' where bucket_id in ('checkins', 'avatars');

-- A plain fixed-days commitment for a user in a group (setting names), written directly.
create function pg_temp.add_plan(p_user text, p_group text)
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
  values (v_group, 'gym', v_uid)
  on conflict do nothing;
  select ga.id into v_activity from public.group_activities ga
  where ga.group_id = v_group and ga.preset_key = 'gym';
  select m.id into v_membership from public.memberships m
  where m.group_id = v_group and m.user_id = v_uid and m.ended_at is null;
  insert into public.commitments (group_id, membership_id, user_id, kind, group_activity_id, schedule_type)
  values (v_group, v_membership, v_uid, 'commitment', v_activity, 'fixed_days')
  returning id into v_id;
  insert into public.commitment_versions (commitment_id, group_id, effective_week_start, days, target)
  values (v_id, v_group, '2027-01-04', array[1, 3, 5]::smallint[], null);
  return v_id;
end;
$$;
select pg_catalog.set_config('test.plan', pg_temp.add_plan('alice', 'g1')::text, true);

-- A check-in of alice's plan captured at p_captured; returns its id.
create function pg_temp.checkin(p_id uuid, p_captured timestamptz)
returns uuid
language sql
as $$
  insert into public.checkins
    (id, group_id, user_id, commitment_id, captured_at, received_at, counted_at, is_late)
  select p_id, c.group_id, c.user_id, c.id, p_captured, p_captured, p_captured, false
  from public.commitments c
  where c.id = current_setting('test.plan')::uuid
  returning id;
$$;

-- A storage object (bucket, name) created at p_created.
create function pg_temp.obj(p_bucket text, p_name text, p_created timestamptz)
returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, owner_id, created_at, updated_at)
  values (p_bucket, p_name, null, p_created, p_created);
$$;

create function pg_temp.queued(p_path text)
returns text
language sql
as $$
  select d.reason from private.storage_deletions d where d.path = p_path;
$$;

-- ===== Retention: the boundary =====
select pg_catalog.set_config('test.k90', pg_temp.checkin(gen_random_uuid(), '2027-03-03 12:00:00+00')::text, true);
select pg_catalog.set_config('test.k89', pg_temp.checkin(gen_random_uuid(), '2027-03-03 12:00:01+00')::text, true);
select is(private.enqueue_retention_deletions(), 1, 'retention stamps one check-in');
select is(
  pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.k90') || '/1080.webp'),
  'retention_1080', 'a check-in captured exactly 90 days ago has its 1080 queued as retention_1080'
);
select is(
  (select full_pruned_at from public.checkins where id = current_setting('test.k90')::uuid),
  '2027-06-01 12:00:00+00'::timestamptz, 'and full_pruned_at = now()'
);
select ok(
  pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.k89') || '/1080.webp') is null
  and (select full_pruned_at from public.checkins where id = current_setting('test.k89')::uuid) is null,
  'one second short of 90 days: nothing queued, not stamped'
);
select ok(
  not exists (select 1 from private.storage_deletions d
              where d.reason = 'retention_1080' and d.path like '%/360.webp'),
  'retention never queues the 360 object'
);
select is(private.enqueue_retention_deletions(), 0, 'a second run stamps nothing');
select is((select count(*)::integer from private.storage_deletions), 1, 'and queues nothing new');

-- ===== Retention: at most 500 per run, then catch-up =====
select pg_temp.checkin(gen_random_uuid(), '2027-01-01 00:00:00+00'::timestamptz + pg_catalog.make_interval(mins => n))
from pg_catalog.generate_series(1, 501) n;
select is(private.enqueue_retention_deletions(), 500, 'a backlog of 501: the first run takes 500');
select is(
  (select count(*)::integer from public.checkins
   where full_pruned_at is null and captured_at <= '2027-03-03 12:00:00+00'),
  1, 'the newest one waits'
);
select is(private.enqueue_retention_deletions(), 1, 'the next run catches up');
select is(private.enqueue_retention_deletions(), 0, 'then nothing is left');
select is((select count(*)::integer from private.storage_deletions where reason = 'retention_1080'), 502,
  'one queue row per pruned check-in');

-- ===== Orphans =====
select pg_catalog.set_config('test.o7', gen_random_uuid()::text, true);
select pg_catalog.set_config('test.o6', gen_random_uuid()::text, true);
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.o7') || '/1080.webp', '2027-05-25 12:00:00+00');
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.o7') || '/360.webp', '2027-05-25 12:00:00+00');
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.o6') || '/1080.webp', '2027-05-25 12:00:01+00');
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.o6') || '/360.webp', '2027-05-26 12:00:00+00');
-- Matched: k89 has a row (objects 30 days old).
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.k89') || '/1080.webp', '2027-05-01 00:00:00+00');
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.k89') || '/360.webp', '2027-05-01 00:00:00+00');
-- k89's id under another group's folder: no check-in of that id in that group.
select pg_catalog.set_config('test.gz', gen_random_uuid()::text, true);
select pg_temp.obj('checkins', current_setting('test.gz') || '/' || current_setting('test.k89') || '/360.webp', '2027-05-01 00:00:00+00');
-- A name the upload policy would never allow.
select pg_temp.obj('checkins', current_setting('test.g1') || '/not-a-uuid/1080.webp', '2027-01-01 00:00:00+00');
-- Avatars: alice's current one and an old version (both 30 days old), bob's 6-day-old spare.
select pg_catalog.set_config('test.av_old', tests.get_supabase_uid('alice')::text || '/' || gen_random_uuid()::text || '.webp', true);
select pg_catalog.set_config('test.av_cur', tests.get_supabase_uid('alice')::text || '/' || gen_random_uuid()::text || '.webp', true);
select pg_catalog.set_config('test.av_bob', tests.get_supabase_uid('bob')::text || '/' || gen_random_uuid()::text || '.webp', true);
select pg_temp.obj('avatars', current_setting('test.av_old'), '2027-05-01 00:00:00+00');
select pg_temp.obj('avatars', current_setting('test.av_cur'), '2027-05-01 00:00:00+00');
select pg_temp.obj('avatars', current_setting('test.av_bob'), '2027-05-26 00:00:00+00');
update public.profiles set avatar_path = current_setting('test.av_cur') where id = tests.get_supabase_uid('alice');

select is(private.enqueue_orphan_deletions(), 4, 'orphans: four objects queued');
select ok(
  pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.o7') || '/1080.webp') = 'orphan'
  and pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.o7') || '/360.webp') = 'orphan',
  'a check-in id with no row, objects exactly 7 days old: both renditions queued as orphan'
);
select ok(
  pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.o6') || '/1080.webp') is null
  and pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.o6') || '/360.webp') is null,
  'objects younger than 7 days (6 days and 7 days less one second) are never queued'
);
select ok(
  pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.k89') || '/1080.webp') is null
  and pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.k89') || '/360.webp') is null,
  'old objects whose check-in row exists are not queued'
);
select is(pg_temp.queued(current_setting('test.gz') || '/' || current_setting('test.k89') || '/360.webp'), 'orphan',
  'a check-in id under the wrong group''s folder is an orphan');
select is(pg_temp.queued(current_setting('test.g1') || '/not-a-uuid/1080.webp'), null,
  'a malformed name is left alone');
select is(pg_temp.queued(current_setting('test.av_old')), 'orphan', 'an old avatar version is queued as orphan');
select is(pg_temp.queued(current_setting('test.av_cur')), null, 'the owner''s current avatar is never queued');
select is(pg_temp.queued(current_setting('test.av_bob')), null, 'a 6-day-old avatar version is not queued yet');
select is(private.enqueue_orphan_deletions(), 0, 'a second orphan run queues nothing new');

-- Retention already queued k90's 1080 and the object is still there (not yet deleted): the check-in
-- row exists, so the orphan scan never touches it either way.
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.k90') || '/360.webp', '2027-01-01 00:00:00+00');
select is(private.enqueue_orphan_deletions(), 0, 'a pruned check-in''s 360 object stays');

-- ===== Group deletion =====
select pg_catalog.set_config('test.gx', gen_random_uuid()::text, true);
select pg_temp.obj('checkins', current_setting('test.g2') || '/' || current_setting('test.gx') || '/1080.webp', '2027-06-01 11:59:00+00');
select pg_temp.obj('checkins', current_setting('test.g2') || '/' || current_setting('test.gx') || '/360.webp', '2027-06-01 11:59:00+00');
select pg_catalog.set_config('test.n_g1', (select count(*)::text from private.storage_deletions where path like current_setting('test.g1') || '/%'), true);
select tests.authenticate_as('carol');
select lives_ok(format($q$ select public.leave_group(%L::uuid) $q$, current_setting('test.g2')),
  'carol, the last member, leaves Solo');
reset role;
select ok(not exists (select 1 from public.groups where id = current_setting('test.g2')::uuid), 'the group is deleted');
select ok(
  pg_temp.queued(current_setting('test.g2') || '/' || current_setting('test.gx') || '/1080.webp') = 'group_deleted'
  and pg_temp.queued(current_setting('test.g2') || '/' || current_setting('test.gx') || '/360.webp') = 'group_deleted',
  'every object of the deleted group is queued as group_deleted (even a minute-old one)'
);
select is(
  (select count(*)::text from private.storage_deletions where path like current_setting('test.g1') || '/%'),
  current_setting('test.n_g1'), 'another group''s objects are not queued'
);
select is(private.enqueue_group_deletions(current_setting('test.g2')::uuid), 0, 'queueing the group again adds nothing');

-- ===== ping_storage_cleanup =====
create function pg_temp.calls() returns integer language sql as $$
  select count(*)::integer from net.http_request_queue where url = 'https://xyz.supabase.co/functions/v1/storage-cleanup'
$$;
select ok(private.ping_storage_cleanup() is not null, 'with due rows the ping posts');
select results_eq(
  $$ select headers ->> 'x-proofy-secret' from net.http_request_queue
     where url = 'https://xyz.supabase.co/functions/v1/storage-cleanup' order by id desc limit 1 $$,
  $$ select s.decrypted_secret collate "default" from vault.decrypted_secrets s where s.name = 'storage_cleanup_secret' $$,
  'one POST to the stored URL with the Vault secret in x-proofy-secret'
);
select is(
  (select timeout_milliseconds from net.http_request_queue
   where url = 'https://xyz.supabase.co/functions/v1/storage-cleanup' order by id desc limit 1),
  120000, 'with a 120 s pg_net timeout'
);

-- Park every row: done, waiting, or out of attempts.
update private.storage_deletions set done_at = now() where reason = 'retention_1080';
update private.storage_deletions set next_attempt_at = now() + interval '1 minute' where reason = 'orphan';
update private.storage_deletions set attempts = 10 where reason = 'group_deleted';
select pg_catalog.set_config('test.calls', pg_temp.calls()::text, true);
select is(private.ping_storage_cleanup(), null::bigint, 'with no due row (done, not yet due, or 10 attempts) the ping returns null');
select is(pg_temp.calls(), current_setting('test.calls')::integer, 'and sends nothing');

-- ===== The tick runs the ping =====
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));
select lives_ok($$ select private.tick() $$, 'the tick runs with nothing due');
select is(pg_temp.calls(), current_setting('test.calls')::integer, 'and does not ping storage-cleanup');
update private.storage_deletions set next_attempt_at = now() where reason = 'orphan';
select lives_ok($$ select private.tick() $$, 'the tick runs with due rows');
select is(pg_temp.calls(), current_setting('test.calls')::integer + 1, 'and pings storage-cleanup once');

select vault.update_secret(
  (select s.id from vault.decrypted_secrets s where s.name = 'storage_cleanup_url'), new_name => 'storage_cleanup_url_off');
select pg_catalog.set_config('test.calls', pg_temp.calls()::text, true);
select is(private.ping_storage_cleanup(), null::bigint, 'without storage_cleanup_url in Vault the ping returns null');
select private.set_storage_cleanup_url('https://xyz.supabase.co/functions/v1/storage-cleanup');

-- ===== claim_storage_deletions =====
-- Five due orphan rows (o7 x2, av_old, gz, and one extra), oldest due first.
insert into private.storage_deletions (bucket, path, reason, next_attempt_at)
values ('avatars', 'extra/late.webp', 'orphan', '2027-06-01 11:00:00+00');
update private.storage_deletions set next_attempt_at = '2027-06-01 10:00:00+00' where reason = 'orphan' and path <> 'extra/late.webp';
select is((select count(*)::integer from private.claim_storage_deletions(2)), 2, 'claim(2) returns two rows');
select ok(
  (select bool_and(next_attempt_at = '2027-06-01 12:10:00+00' and attempts = 1) from private.storage_deletions
   where reason = 'orphan' and next_attempt_at > now())
  and (select count(*) from private.storage_deletions where reason = 'orphan' and next_attempt_at > now()) = 2,
  'claimed rows are leased for 10 minutes and the claim counts the attempt (a run that dies still uses one up)'
);
select ok(
  (select bool_and(last_error = 'claimed; no result recorded') from private.storage_deletions
   where reason = 'orphan' and next_attempt_at > now()),
  'until a result is recorded, last_error says so (a run that died shows up in the daily check)'
);
select is((select count(*)::integer from private.claim_storage_deletions(10)), 3, 'the next claim gets only the three unleased rows');
select is((select count(*)::integer from private.claim_storage_deletions(10)), 0, 'then nothing (done, leased, exhausted rows are skipped)');
insert into private.storage_deletions (bucket, path, reason)
select 'checkins', 'bulk/' || n || '.webp', 'orphan' from pg_catalog.generate_series(1, 250) n;
update private.storage_deletions set next_attempt_at = '2027-06-01 11:00:00+00' where path like 'bulk/%';
select is((select count(*)::integer from private.claim_storage_deletions(1000)), 200, 'a claim returns at most 200 rows');

-- ===== finish_storage_deletion =====
select pg_catalog.set_config('test.f', (select id::text from private.storage_deletions where path = 'bulk/1.webp'), true);
select ok(private.finish_storage_deletion(current_setting('test.f')::uuid, null), 'finish with no error marks the row');
select results_eq(
  format($q$ select done_at, last_error from private.storage_deletions where id = %L $q$, current_setting('test.f')),
  $$ values ('2027-06-01 12:00:00+00'::timestamptz, null::text) $$,
  'done_at = now() (already-gone objects are reported the same way)'
);
select ok(not private.finish_storage_deletion(current_setting('test.f')::uuid, 'late error'), 'a done row is left alone');

select pg_catalog.set_config('test.e', (select id::text from private.storage_deletions where path = 'bulk/2.webp'), true);
-- One try of row e: claimed first (it is made the oldest due row), then failed.
create function pg_temp.fail_and_wait() returns interval language sql as $$
  update private.storage_deletions set next_attempt_at = '2000-01-01 00:00:00+00'
  where id = current_setting('test.e')::uuid;
  select pg_catalog.count(*) from private.claim_storage_deletions(1) c where c.id = current_setting('test.e')::uuid;
  select private.finish_storage_deletion(current_setting('test.e')::uuid, 'Storage answered 500');
  select d.next_attempt_at - now() from private.storage_deletions d where d.id = current_setting('test.e')::uuid;
$$;
update private.storage_deletions set attempts = 0 where id = current_setting('test.e')::uuid;
select is(pg_temp.fail_and_wait(), interval '1 minute', 'first failure: retry after 1 minute');
select is(pg_temp.fail_and_wait(), interval '5 minutes', 'second: 5 minutes');
select is(pg_temp.fail_and_wait(), interval '30 minutes', 'third: 30 minutes');
select is(pg_temp.fail_and_wait(), interval '1 hour', 'fourth and later: hourly');
select results_eq(
  format($q$ select attempts, last_error, done_at from private.storage_deletions where id = %L $q$, current_setting('test.e')),
  $$ values (4, 'Storage answered 500'::text, null::timestamptz) $$,
  'attempts counted, last_error stored, not done'
);
update private.storage_deletions set attempts = 9 where id = current_setting('test.e')::uuid;
select pg_temp.fail_and_wait();
select ok(
  not exists (select 1 from private.claim_storage_deletions(200) c where c.id = current_setting('test.e')::uuid)
  and (select attempts from private.storage_deletions where id = current_setting('test.e')::uuid) = 10,
  'after the 10th failed attempt the row is never claimed again (it stays for the daily check)'
);
update private.storage_deletions set next_attempt_at = now() - interval '1 second'
where id = current_setting('test.e')::uuid;
select ok(not exists (select 1 from private.claim_storage_deletions(200) c where c.id = current_setting('test.e')::uuid),
  'even once its next attempt time has passed');

-- ===== An orphan that is referenced again is dropped, never deleted =====
select pg_catalog.set_config('test.late', gen_random_uuid()::text, true);
insert into private.storage_deletions (bucket, path, reason, next_attempt_at)
values ('checkins', current_setting('test.g1') || '/' || current_setting('test.late') || '/1080.webp', 'orphan', '2000-01-01 00:00:00+00'),
       ('checkins', current_setting('test.g1') || '/' || current_setting('test.late') || '/360.webp', 'orphan', '2000-01-01 00:00:00+00'),
       ('avatars', current_setting('test.av_bob'), 'orphan', '2000-01-01 00:00:00+00');
-- The held upload's check-in is posted after all; bob makes that version his avatar.
select pg_temp.checkin(current_setting('test.late')::uuid, '2027-05-20 08:00:00+00');
update public.profiles set avatar_path = current_setting('test.av_bob') where id = tests.get_supabase_uid('bob');
select ok(
  not exists (
    select 1 from private.claim_storage_deletions(200) c
    where c.path like '%' || current_setting('test.late') || '%' or c.path = current_setting('test.av_bob')),
  'the claim never hands out an orphan whose check-in now exists or that is the current avatar'
);
select ok(
  not exists (select 1 from private.storage_deletions d
              where d.path like '%' || current_setting('test.late') || '%' or d.path = current_setting('test.av_bob')),
  'those queue rows are dropped'
);

-- ===== Step 7 through the tick (not the enqueue functions directly) =====
select pg_catalog.set_config('test.kt', pg_temp.checkin(gen_random_uuid(), '2027-02-01 00:00:00+00')::text, true);
select pg_catalog.set_config('test.ot', gen_random_uuid()::text, true);
select pg_temp.obj('checkins', current_setting('test.g1') || '/' || current_setting('test.ot') || '/360.webp', '2027-05-20 00:00:00+00');
insert into public.notifications (user_id, group_id, type)
values (tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge');
update public.notifications set created_at = now() - interval '31 days'
where user_id = tests.get_supabase_uid('alice') and type = 'nudge';
select is(private.tick_step_7_retention(), null, 'step 7 returns null when every part works');
select ok(
  pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.kt') || '/1080.webp') = 'retention_1080'
  and (select full_pruned_at from public.checkins where id = current_setting('test.kt')::uuid) = now()
  and pg_temp.queued(current_setting('test.g1') || '/' || current_setting('test.ot') || '/360.webp') = 'orphan'
  and not exists (select 1 from public.notifications where user_id = tests.get_supabase_uid('alice') and type = 'nudge'),
  'step 7 prunes old notifications, queues retention and queues orphans'
);

-- One part failing never stops the others; the error reaches the heartbeat as step 7.
create or replace function private.enqueue_orphan_deletions()
returns integer language plpgsql set search_path = '' as $$
begin
  raise exception 'orphan scan broke';
end;
$$;
select pg_catalog.set_config('test.kf', pg_temp.checkin(gen_random_uuid(), '2027-02-02 00:00:00+00')::text, true);
select is(private.tick_step_7_retention(), 'orphans: orphan scan broke', 'step 7 returns the failing part''s error');
select ok(
  (select full_pruned_at from public.checkins where id = current_setting('test.kf')::uuid) is not null,
  'and retention still ran'
);
select pg_catalog.set_config('test.kf2', pg_temp.checkin(gen_random_uuid(), '2027-02-03 00:00:00+00')::text, true);
select lives_ok($$ select private.tick() $$, 'the tick runs with a broken orphan scan');
select results_eq(
  $$ select last_error_step, last_error from public.heartbeat $$,
  $$ values (7::smallint, 'orphans: orphan scan broke'::text) $$,
  'the heartbeat records step 7 and the error'
);
select ok(
  (select full_pruned_at from public.checkins where id = current_setting('test.kf2')::uuid) is not null,
  'retention ran inside that tick'
);

-- ===== Clients =====
select tests.authenticate_as('alice');
select throws_ok($$ select * from private.storage_deletions $$, '42501', null, 'authenticated cannot read storage_deletions');
select throws_ok($$ select * from private.claim_storage_deletions(1) $$, '42501', null, 'authenticated cannot claim');
select throws_ok(format($q$ select private.finish_storage_deletion(%L::uuid, null) $q$, current_setting('test.e')),
  '42501', null, 'authenticated cannot finish');
set local role anon;
select throws_ok($$ select * from private.storage_deletions $$, '42501', null, 'anon cannot read storage_deletions');
select throws_ok($$ select * from private.claim_storage_deletions(1) $$, '42501', null, 'anon cannot claim');
reset role;

select * from finish();
rollback;
