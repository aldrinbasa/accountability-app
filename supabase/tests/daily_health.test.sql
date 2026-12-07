-- Daily health check (Story 7.4): heartbeat.last_ok_at (set by a clean tick, kept by a failed one,
-- the error fields kept as history), the tick's per-step handling unchanged (step 3 failing still
-- runs step 7 and skips only the lock step), private.redact_ids, private.daily_health (every failure
-- and warning rule at its boundary, nothing personal in its output) and grants per role.
--
-- The report is called with an explicit p_now, so no clock is frozen for it. The file starts from a
-- clean slate inside its transaction (queues, unsent pushes, audit log), so it also passes against a
-- restored copy of real data (daily-ops restore check).
begin;
select plan(38);

select tests.create_supabase_user('alice');
select tests.authenticate_as('alice');
select public.save_profile('Alice', 'UTC');
select pg_catalog.set_config('test.g1', public.create_group('Crew')::text, true);
reset role;

-- Hold the tick lock for the whole file, so the real pg_cron job (CI's local stack) never runs a tick
-- under these assertions; private.tick() in this session still takes it (same session).
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('proofy.tick'));

alter function private.tick_step_8_heartbeat(smallint, text, timestamptz) set search_path = test_overrides, pg_catalog;
alter function private.tick() set search_path = test_overrides, pg_catalog;

delete from private.storage_deletions;
update public.notifications set push_status = 'sent' where push_status in ('pending', 'sending');
delete from auth.audit_log_entries;

-- ===== Shape and grants =====
select has_column('public', 'heartbeat', 'last_ok_at', 'heartbeat has last_ok_at');
select col_type_is('public', 'heartbeat', 'last_ok_at', 'timestamp with time zone', 'last_ok_at is a timestamptz');
select col_is_null('public', 'heartbeat', 'last_ok_at', 'last_ok_at is nullable (additive)');
select ok(
  not exists (
    select 1
    from (values ('private.daily_health(timestamptz)'), ('private.redact_ids(text, integer)'),
                 ('private.auth_email_sends_24h(timestamptz)'),
                 ('private.tick_step_8_heartbeat(smallint, text, timestamptz)')) f(sig)
    cross join (values ('authenticated'), ('anon'), ('public')) r(role)
    where has_function_privilege(r.role, f.sig, 'EXECUTE')),
  'authenticated, anon and PUBLIC cannot execute the report, its helpers or step 8'
);
select ok(
  not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid in ('private.daily_health(timestamptz)'::regprocedure, 'private.redact_ids(text, integer)'::regprocedure)
      and (p.prosecdef or not (p.proconfig @> array['search_path=""']))),
  'both are security invoker with an empty search_path'
);
select tests.authenticate_as('alice');
select throws_ok($$ select private.daily_health() $$, '42501', null, 'authenticated cannot run the report');
reset role;

-- ===== Step 8 and last_ok_at =====
select tests.freeze_time('2031-03-03 10:00:00+00');
update public.heartbeat set last_ok_at = null, last_error_step = null, last_error = null, last_error_at = null;
select private.tick_step_8_heartbeat(null, null, null);
select results_eq(
  $$ select last_run_at, last_ok_at from public.heartbeat $$,
  $$ values ('2031-03-03 10:00:00+00'::timestamptz, '2031-03-03 10:00:00+00'::timestamptz) $$,
  'a clean run sets last_run_at and last_ok_at'
);
select tests.freeze_time('2031-03-03 10:01:00+00');
select private.tick_step_8_heartbeat(4::smallint, 'misses broke', '2031-03-03 10:01:00+00');
select results_eq(
  $$ select last_run_at, last_ok_at, last_error_step, last_error from public.heartbeat $$,
  $$ values ('2031-03-03 10:01:00+00'::timestamptz, '2031-03-03 10:00:00+00'::timestamptz, 4::smallint, 'misses broke'::text) $$,
  'a failed run moves last_run_at, keeps last_ok_at and records the error'
);
select tests.freeze_time('2031-03-03 10:02:00+00');
select private.tick_step_8_heartbeat(null, null, null);
select results_eq(
  $$ select last_ok_at, last_error_step, last_error, last_error_at from public.heartbeat $$,
  $$ values ('2031-03-03 10:02:00+00'::timestamptz, 4::smallint, 'misses broke'::text, '2031-03-03 10:01:00+00'::timestamptz) $$,
  'a clean run moves last_ok_at and keeps the last error as history'
);
delete from public.heartbeat;
select private.tick_step_8_heartbeat(null, null, null);
select is((select last_ok_at from public.heartbeat), '2031-03-03 10:02:00+00'::timestamptz,
  'a missing heartbeat row is recreated with last_ok_at');

-- ===== The tick: a full clean run, then step 3 failing =====
select tests.freeze_time('2031-03-03 10:03:00+00');
select lives_ok($$ select private.tick() $$, 'a tick runs');
select is((select last_ok_at from public.heartbeat), '2031-03-03 10:03:00+00'::timestamptz,
  'a tick with every step succeeding sets last_ok_at');

create table pg_temp.step_runs (step text);
create or replace function private.tick_step_3_close_votes()
returns text language plpgsql set search_path = '' as $$
begin
  raise exception 'votes broke';
end;
$$;
create or replace function private.lock_due_weeks()
returns text language plpgsql set search_path = '' as $$
begin
  insert into pg_temp.step_runs values ('5');
  return null;
end;
$$;
create or replace function private.tick_step_7_retention()
returns text language plpgsql set search_path = '' as $$
begin
  insert into pg_temp.step_runs values ('7');
  return null;
end;
$$;
select tests.freeze_time('2031-03-03 10:04:00+00');
select lives_ok($$ select private.tick() $$, 'a tick runs with step 3 failing');
select results_eq(
  $$ select last_run_at, last_ok_at, last_error_step, last_error from public.heartbeat $$,
  $$ values ('2031-03-03 10:04:00+00'::timestamptz, '2031-03-03 10:03:00+00'::timestamptz, 3::smallint, 'votes broke'::text) $$,
  'step 3 failing: last_run_at moves, last_ok_at stays, step 3 and its error are recorded'
);
select is((select pg_catalog.array_agg(step order by step) from pg_temp.step_runs), array['7'],
  'step 7 still ran and only the lock step (5) was skipped');

-- ===== redact_ids =====
select is(private.redact_ids('row 0b9e1c4a-1f2d-4c3b-9a8e-7d6c5b4a3f21 and 0B9E1C4A-1F2D-4C3B-9A8E-7D6C5B4A3F21 failed'),
  'row <id> and <id> failed', 'every UUID (any case) becomes <id>');
select is(private.redact_ids(repeat('x', 400)), repeat('x', 300), 'cut to 300 characters by default');
select is(private.redact_ids('abcdef', 3), 'abc', 'or to the given length');
select is(private.redact_ids(null), null, 'null stays null');

-- ===== daily_health: failures =====
update public.heartbeat
set last_run_at = '2031-04-01 12:00:00+00', last_ok_at = '2031-04-01 11:50:00+00',
    last_error_step = 6, last_error_at = '2031-04-01 11:55:00+00',
    last_error = 'boom for 0b9e1c4a-1f2d-4c3b-9a8e-7d6c5b4a3f21';
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'failures', '[]'::jsonb,
  'last_ok_at exactly 10 minutes old and an active tick job: no failure');
select ok(
  (select r ->> 'last_run_at' is not null and r ->> 'last_ok_at' is not null
          and (r ->> 'last_error_step')::integer = 6 and r ->> 'last_error' = 'boom for <id>'
          and r ->> 'tick_job' = 'active'
   from (select private.daily_health('2031-04-01 12:00:00+00') as r) x),
  'the report carries the heartbeat fields (error redacted) and the job state'
);
select is(private.daily_health('2031-04-01 12:00:01+00') -> 'failures',
  '["The tick has not finished cleanly for 10 minutes (last_ok_at 2031-04-01 11:50:00 UTC)."]'::jsonb,
  'one second over 10 minutes: the report fails, saying how long and since when');
update public.heartbeat set last_ok_at = null;
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'failures',
  '["The tick has never finished cleanly (heartbeat last_ok_at is empty)."]'::jsonb,
  'last_ok_at empty: fails');
update public.heartbeat set last_ok_at = '2031-04-01 11:59:00+00';
select cron.alter_job((select jobid from cron.job where jobname = 'proofy-tick'), active := false);
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'failures',
  '["The pg_cron job proofy-tick is inactive."]'::jsonb, 'an inactive tick job fails');
select cron.unschedule('proofy-tick');
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'failures',
  '["The pg_cron job proofy-tick is missing."]'::jsonb, 'a missing tick job fails');
select is((private.daily_health('2031-04-01 12:00:00+00') ->> 'tick_job'), 'missing', 'and says so');
select cron.schedule('proofy-tick', '* * * * *', 'select private.tick()');

-- ===== daily_health: warnings =====
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'warnings', '[]'::jsonb,
  'clean queues and no Auth email: no warning');

insert into private.storage_deletions (bucket, path, reason, attempts, last_error, queued_at)
values ('checkins', 'g/c/1080.webp', 'retention_1080', 9, 'x', '2031-03-01 00:00:00+00');
select is((private.daily_health('2031-04-01 12:00:00+00') ->> 'stuck_deletions')::integer, 0, '9 attempts is not stuck');
insert into private.storage_deletions (bucket, path, reason, attempts, last_error, queued_at, kind, user_id)
values ('checkins', 'g/c2/1080.webp', 'account_deleted', 10,
        'storage 500 for 0b9e1c4a-1f2d-4c3b-9a8e-7d6c5b4a3f21', '2031-03-02 00:00:00+00',
        'object', tests.get_supabase_uid('alice'));
insert into private.storage_deletions (bucket, path, reason, attempts, queued_at, done_at)
values ('checkins', 'g/c3/1080.webp', 'orphan', 10, '2031-03-02 00:00:00+00', '2031-03-03 00:00:00+00');
select ok(
  (select (r ->> 'stuck_deletions')::integer = 1
          and r -> 'warnings' = '["1 storage deletion(s) stopped after 10 attempts (1 belong to a deleted account and hold back its Auth-user delete)."]'::jsonb
   from (select private.daily_health('2031-04-01 12:00:00+00') as r) x),
  '10 attempts and not done is stuck (a done row is not), and a deleted account''s row says it blocks the Auth delete'
);
select ok(
  (select s ->> 'kind' = 'object' and s ->> 'reason' = 'account_deleted' and (s ->> 'attempts')::integer = 10
          and (s ->> 'has_user')::boolean and s ->> 'last_error' = 'storage 500 for <id>'
          and not (s ? 'path') and not (s ? 'user_id')
   from (select private.daily_health('2031-04-01 12:00:00+00') -> 'stuck_rows' -> 0 as s) x),
  'a stuck row shows kind, reason, attempts and has_user, its error redacted, never its path or user id'
);
delete from private.storage_deletions;

insert into public.notifications (user_id, group_id, type, push_status, created_at)
values (tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge', 'pending', '2031-04-01 11:00:00+00'),
       (tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge', 'sending', '2031-04-01 10:00:00+00'),
       (tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge', 'pending', '2031-04-01 11:30:00+00'),
       (tests.get_supabase_uid('alice'), current_setting('test.g1')::uuid, 'nudge', 'failed', '2031-04-01 09:00:00+00');
select ok(
  (select (r ->> 'unsent_push')::integer = 1
          and r -> 'warnings' = '["1 push notification(s) unsent for over 1 hour."]'::jsonb
   from (select private.daily_health('2031-04-01 12:00:00+00') as r) x),
  'pending or sending for exactly 1 hour is not counted yet; failed is not unsent'
);
select is((private.daily_health('2031-04-01 12:00:01+00') ->> 'unsent_push')::integer, 2,
  'one second later the hour-old row counts too');
update public.notifications set push_status = 'sent' where push_status in ('pending', 'sending');

insert into auth.audit_log_entries (id, payload, created_at, ip_address)
select gen_random_uuid(), json_build_object('action', 'user_recovery_requested'), '2031-04-01 11:00:00+00', ''
from generate_series(1, 78);
insert into auth.audit_log_entries (id, payload, created_at, ip_address)
values (gen_random_uuid(), json_build_object('action', 'user_confirmation_requested'), '2031-03-31 12:00:01+00', ''),
       (gen_random_uuid(), json_build_object('action', 'login'), '2031-04-01 11:00:00+00', ''),
       (gen_random_uuid(), json_build_object('action', 'user_invited'), '2031-03-31 12:00:00+00', '');
select ok(
  (select (r ->> 'auth_emails_24h')::integer = 79 and r -> 'warnings' = '[]'::jsonb
   from (select private.daily_health('2031-04-01 12:00:00+00') as r) x),
  '79 email sends in 24 h (a login and a send exactly 24 h ago do not count): no warning'
);
insert into auth.audit_log_entries (id, payload, created_at, ip_address)
values (gen_random_uuid(), json_build_object('action', 'user_repeated_signup'), '2031-04-01 12:00:00+00', '');
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'warnings',
  '["80 Auth emails in the last 24 h (Resend Free allows 100 per day)."]'::jsonb,
  '80 email sends: a warning');
select is((private.daily_health('2031-04-01 12:00:00+00') -> 'failures'), '[]'::jsonb,
  'warnings never fail the report');


-- The Auth count unreadable (a permission or shape change): a warning with the error redacted,
-- never a failed report.
create or replace function private.auth_email_sends_24h(p_now timestamptz)
returns integer language plpgsql set search_path = '' as $$
begin
  raise exception 'permission denied for table audit_log_entries (0b9e1c4a-1f2d-4c3b-9a8e-7d6c5b4a3f21)';
end;
$$;
select ok(
  (select r ->> 'auth_emails_24h' is null
          and r -> 'warnings' = '["Auth email count unreadable: permission denied for table audit_log_entries (<id>)"]'::jsonb
   from (select private.daily_health('2031-04-01 12:00:00+00') as r) x),
  'an unreadable audit log: the count is null and a redacted warning says why'
);
select is((private.daily_health('2031-04-01 12:00:00+00') -> 'failures'), '[]'::jsonb,
  'and the report still does not fail');

-- No heartbeat row at all: its own failure, not "never finished cleanly".
delete from public.heartbeat;
select is(private.daily_health('2031-04-01 12:00:00+00') -> 'failures',
  '["The heartbeat row is missing (the tick recreates it on its next run)."]'::jsonb,
  'a missing heartbeat row fails with its own message');

select * from finish();
rollback;
