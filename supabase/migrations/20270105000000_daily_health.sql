-- Daily health check (Story 7.4, NFR20, AD-7, AD-16, AD-19).
--
-- The daily-ops workflow (.github/workflows/daily-ops.yml) connects as the project's `postgres`
-- role and reads one report, private.daily_health(), which decides what fails the job and what is
-- only a warning, so the rules live in SQL (pgTAP-tested) and the workflow only prints them.
--
-- Additive only: a nullable heartbeat column, tick step 8 redefined in place (same signature, same
-- upsert, plus last_ok_at), and two new private functions. tick() itself is unchanged: it already
-- calls step 8 with a null error step exactly when steps 1-7 all succeeded (the pings after step 7
-- are warnings and never count). No client role may execute anything here.
--
-- The repository is public, so job summaries are public: the report never returns paths, emails or
-- user ids, and private.redact_ids() replaces any UUID inside error text with <id>.

-- 1. The heartbeat's last fully successful run. Null until the first clean tick after this
--    migration (the daily check treats null as stale).
alter table public.heartbeat
  add column if not exists last_ok_at timestamptz null;

-- 2. Tick step 8 (from 20261121000000_tick.sql): unchanged upsert, plus last_ok_at = now() when no
--    step failed in this run. A failed run keeps last_ok_at, and a clean run keeps the last error
--    fields as history.
create or replace function private.tick_step_8_heartbeat(
  p_error_step smallint default null,
  p_error text default null,
  p_error_at timestamptz default null
)
returns void
language sql
set search_path = ''
as $$
  -- An upsert, so a missing row is recreated rather than silently skipped.
  insert into public.heartbeat as h (id, last_run_at, last_error_step, last_error, last_error_at, last_ok_at)
  values (true, now(), p_error_step,
          case when p_error_step is null then null else p_error end,
          case when p_error_step is null then null else p_error_at end,
          case when p_error_step is null then now() else null end)
  on conflict (id) do update
  set last_run_at = excluded.last_run_at,
      last_error_step = case when p_error_step is null then h.last_error_step else p_error_step end,
      last_error = case when p_error_step is null then h.last_error else p_error end,
      last_error_at = case when p_error_step is null then h.last_error_at else p_error_at end,
      last_ok_at = case when p_error_step is null then excluded.last_run_at else h.last_ok_at end;
$$;

-- 3. Error text for a public job summary: every UUID becomes <id>, and it is cut to p_max chars.
create or replace function private.redact_ids(p_text text, p_max integer default 300)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.left(
    pg_catalog.regexp_replace(
      p_text,
      '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}',
      '<id>', 'g'),
    greatest(coalesce(p_max, 300), 1));
$$;

-- 4. Auth emails sent in the 24 hours up to p_now, from the Auth service's audit log (the actions
--    that send a confirmation, recovery/magic-link, invite or reauthentication email). Raises when the
--    table is unreadable; daily_health turns that into a warning. Blind spot: a project that stops
--    writing the audit log to the database reads 0 here.
create or replace function private.auth_email_sends_24h(p_now timestamptz)
returns integer
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  execute $q$
    select count(*)::integer
    from auth.audit_log_entries a
    where a.created_at > $1 - interval '24 hours'
      and a.created_at <= $1
      and (a.payload ->> 'action') in ('user_confirmation_requested', 'user_recovery_requested',
                                       'user_invited', 'user_reauthenticate_requested',
                                       'user_repeated_signup')
  $q$ into v_count using p_now;
  return v_count;
end;
$$;

-- 5. The daily report. Failures (the job fails): the tick has not finished cleanly for over 10
--    minutes (or never), or the pg_cron job `proofy-tick` is missing or inactive. Warnings (job
--    stays green): storage deletions stuck after 10 attempts (7.1; an object row that is stuck
--    also blocks its account's Auth-user delete, 7.2), push rows unsent for over 1 hour (6.3),
--    and Auth emails in the last 24 h at 80 or more of Resend's 100 per day (or unreadable).
create or replace function private.daily_health(p_now timestamptz default pg_catalog.now())
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_hb public.heartbeat%rowtype;
  v_job text;
  v_ok_age interval;
  v_stuck integer;
  v_stuck_blocking integer;
  v_stuck_rows jsonb;
  v_unsent integer;
  v_emails integer;
  v_emails_error text;
  v_failures text[] := '{}';
  v_warnings text[] := '{}';
begin
  select * into v_hb from public.heartbeat h where h.id;
  if not found then
    v_failures := v_failures || 'The heartbeat row is missing (the tick recreates it on its next run).'::text;
  end if;

  select case when j.active then 'active' else 'inactive' end
  into v_job
  from cron.job j
  where j.jobname = 'proofy-tick';
  v_job := coalesce(v_job, 'missing');

  v_ok_age := p_now - v_hb.last_ok_at;
  if v_hb.id is null then
    null;
  elsif v_hb.last_ok_at is null then
    v_failures := v_failures || 'The tick has never finished cleanly (heartbeat last_ok_at is empty).'::text;
  elsif v_ok_age > interval '10 minutes' then
    v_failures := v_failures || pg_catalog.format(
      'The tick has not finished cleanly for %s minutes (last_ok_at %s UTC).',
      pg_catalog.floor(extract(epoch from v_ok_age) / 60)::bigint,
      pg_catalog.to_char(v_hb.last_ok_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS'));
  end if;
  if v_job <> 'active' then
    v_failures := v_failures || pg_catalog.format('The pg_cron job proofy-tick is %s.', v_job);
  end if;

  select count(*)::integer,
         count(*) filter (where d.kind = 'object' and d.user_id is not null)::integer
  into v_stuck, v_stuck_blocking
  from private.storage_deletions d
  where d.done_at is null and d.attempts >= 10;

  select coalesce(pg_catalog.jsonb_agg(r order by r ->> 'queued_at', r ->> 'id'), '[]'::jsonb)
  into v_stuck_rows
  from (
    select pg_catalog.jsonb_build_object(
             'id', d.id,
             'kind', d.kind,
             'bucket', d.bucket,
             'reason', d.reason,
             'attempts', d.attempts,
             'has_user', d.user_id is not null,
             'queued_at', d.queued_at,
             'last_error', private.redact_ids(d.last_error, 120)) as r
    from private.storage_deletions d
    where d.done_at is null and d.attempts >= 10
    order by d.queued_at, d.id
    limit 20
  ) s;

  if v_stuck > 0 then
    v_warnings := v_warnings || pg_catalog.format(
      '%s storage deletion(s) stopped after 10 attempts%s.', v_stuck,
      case when v_stuck_blocking > 0
        then pg_catalog.format(' (%s belong to a deleted account and hold back its Auth-user delete)',
                               v_stuck_blocking)
        else '' end);
  end if;

  select count(*)::integer into v_unsent
  from public.notifications n
  where n.push_status in ('pending', 'sending')
    and n.created_at < p_now - interval '1 hour';
  if v_unsent > 0 then
    v_warnings := v_warnings || pg_catalog.format('%s push notification(s) unsent for over 1 hour.', v_unsent);
  end if;

  -- The Auth count is read defensively: a permission or shape change becomes a warning, never a
  -- failed report.
  begin
    v_emails := private.auth_email_sends_24h(p_now);
  exception when others then
    v_emails := null;
    v_emails_error := private.redact_ids(sqlerrm, 120);
  end;
  if v_emails is null then
    v_warnings := v_warnings || pg_catalog.format('Auth email count unreadable: %s', v_emails_error);
  elsif v_emails >= 80 then
    v_warnings := v_warnings || pg_catalog.format(
      '%s Auth emails in the last 24 h (Resend Free allows 100 per day).', v_emails);
  end if;

  return pg_catalog.jsonb_build_object(
    'checked_at', p_now,
    'last_run_at', v_hb.last_run_at,
    'last_ok_at', v_hb.last_ok_at,
    'last_error_step', v_hb.last_error_step,
    'last_error', private.redact_ids(v_hb.last_error, 300),
    'last_error_at', v_hb.last_error_at,
    'tick_job', v_job,
    'stuck_deletions', v_stuck,
    'stuck_rows', v_stuck_rows,
    'unsent_push', v_unsent,
    'auth_emails_24h', v_emails,
    'failures', pg_catalog.to_jsonb(v_failures),
    'warnings', pg_catalog.to_jsonb(v_warnings)
  );
end;
$$;

-- 6. Grants (AD-16): nothing here is a client RPC.
revoke execute on function private.tick_step_8_heartbeat(smallint, text, timestamptz)
  from public, anon, authenticated;
revoke execute on function private.redact_ids(text, integer) from public, anon, authenticated;
revoke execute on function private.auth_email_sends_24h(timestamptz) from public, anon, authenticated;
revoke execute on function private.daily_health(timestamptz) from public, anon, authenticated;
