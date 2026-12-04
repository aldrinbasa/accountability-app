-- push-send (Story 6.3, FR-34, FR-35, AD-7, AD-10, AD-16).
--
-- The Edge Function `push-send` delivers pending notifications rows (Story 6.2) by Web Push. The
-- tick pings it through pg_net, only when rows wait, with the shared secret from Vault
-- (`push_send_secret`); the function checks that secret with private.push_send_secret_ok over its
-- own database connection, claims rows with private.claim_push_batch (`for update skip locked`),
-- and records each outcome with private.finish_push. The secret is generated here, server side,
-- once per database: it never exists in the repo or in CI. The function's URL depends on the
-- project ref, so CI writes it with private.set_push_send_url after the migrations (Vault
-- `push_send_url`); without it the ping does nothing.
--
-- Additive only: the pg_net extension, a Vault secret, new private functions, and the tick replaced
-- in place with the ping before the heartbeat. No client role may execute any of them. The
-- routines call now() unqualified on purpose (pgTAP re-points their search_path at test_overrides
-- so tests.freeze_time moves the clock).

-- 1. pg_net (the tick's HTTP call). Its functions live in schema `net`.
create extension if not exists pg_net with schema extensions;

-- 2. The shared secret, generated once (two random UUIDs, 244 random bits) and kept on re-runs.
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets s where s.name = 'push_send_secret') then
    perform vault.create_secret(
      pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
        || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
      'push_send_secret',
      'Shared secret the tick sends to the push-send Edge Function (Story 6.3)'
    );
  end if;
end;
$$;

-- 3. The function's secret check. False for null, empty or a mismatch, and when the secret is
--    missing.
create or replace function private.push_send_secret_ok(p_secret text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(p_secret, '') <> ''
    and exists (
      select 1
      from vault.decrypted_secrets s
      where s.name = 'push_send_secret'
        and s.decrypted_secret = p_secret
    );
$$;

-- 4. CI writes the function URL (https://<ref>.supabase.co/functions/v1/push-send) after the
--    migrations. Anything else raises invalid_push_send_url and changes nothing.
create or replace function private.set_push_send_url(p_url text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_url is null or p_url !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?/functions/v1/push-send$' then
    raise exception 'invalid_push_send_url';
  end if;

  select s.id into v_id from vault.decrypted_secrets s where s.name = 'push_send_url';
  if v_id is null then
    perform vault.create_secret(p_url, 'push_send_url', 'push-send Edge Function URL (Story 6.3)');
  else
    perform vault.update_secret(v_id, p_url);
  end if;
end;
$$;

-- 5. Claim up to p_limit (1 to 100) rows to push: pending, or sending but claimed more than 5
--    minutes ago (a run that died). Rows another run holds are skipped (skip locked), so two runs
--    never claim the same row. p_exclude lists rows this run already handled (a returned retry
--    waits for the next run). Each row comes with whether its recipient is still a current member
--    of its group and the recipient's 10 most recently seen subscriptions.
create or replace function private.claim_push_batch(p_limit integer, p_exclude uuid[] default '{}')
returns table (
  id uuid,
  user_id uuid,
  group_id uuid,
  type text,
  target_kind text,
  target_id uuid,
  week_start date,
  params jsonb,
  created_at timestamptz,
  push_attempts integer,
  is_member boolean,
  subscriptions jsonb
)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  return query
  with picked as (
    select n.id
    from public.notifications n
    where n.push_wanted
      and n.push_status in ('pending', 'sending')
      and (n.push_status = 'pending' or n.push_claimed_at < now() - interval '5 minutes')
      and n.id <> all (coalesce(p_exclude, '{}'::uuid[]))
    order by n.created_at, n.id
    limit greatest(1, least(coalesce(p_limit, 100), 100))
    for update of n skip locked
  ),
  claimed as (
    update public.notifications n
    set push_status = 'sending',
        push_claimed_at = now()
    from picked
    where n.id = picked.id
    returning n.id, n.user_id, n.group_id, n.type, n.target_kind, n.target_id, n.week_start,
              n.params, n.created_at, n.push_attempts
  )
  select
    c.id, c.user_id, c.group_id, c.type, c.target_kind, c.target_id, c.week_start, c.params,
    c.created_at, c.push_attempts,
    exists (
      select 1
      from public.memberships m
      where m.group_id = c.group_id
        and m.user_id = c.user_id
        and m.ended_at is null
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)
               order by s.last_seen_at desc, s.id)
      from (
        select ps.id, ps.endpoint, ps.p256dh, ps.auth, ps.last_seen_at
        from public.push_subscriptions ps
        where ps.user_id = c.user_id
        order by ps.last_seen_at desc, ps.id
        limit 10
      ) s
    ), '[]'::jsonb)
  from claimed c
  order by c.created_at, c.id;
end;
$$;

-- 6. Record a claimed row's outcome: 'sent' (pushed_at = now()), 'skipped', or 'retry' (one more
--    attempt; back to pending, or failed after the third). p_gone lists the recipient's
--    subscriptions the push service answered 404 or 410 for (or whose keys were invalid); they are
--    deleted (only the row's own recipient's). A row that is no longer `sending` is left alone
--    (null is returned); otherwise the new status.
create or replace function private.finish_push(p_id uuid, p_outcome text, p_gone uuid[] default '{}')
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_status text;
begin
  if p_outcome is null or p_outcome not in ('sent', 'skipped', 'retry') then
    raise exception 'invalid_outcome';
  end if;

  select n.user_id into v_user_id
  from public.notifications n
  where n.id = p_id
    and n.push_status = 'sending'
  for update;

  if v_user_id is null then
    return null;
  end if;

  if coalesce(pg_catalog.cardinality(p_gone), 0) > 0 then
    delete from public.push_subscriptions ps
    where ps.id = any (p_gone)
      and ps.user_id = v_user_id;
  end if;

  update public.notifications n
  set push_status = case
        when p_outcome = 'sent' then 'sent'
        when p_outcome = 'skipped' then 'skipped'
        when n.push_attempts + 1 >= 3 then 'failed'
        else 'pending'
      end,
      push_attempts = n.push_attempts + case when p_outcome = 'retry' then 1 else 0 end,
      pushed_at = case when p_outcome = 'sent' then now() else n.pushed_at end
  where n.id = p_id
  returning n.push_status into v_status;

  return v_status;
end;
$$;

-- 7. The tick's ping: one pg_net POST to push-send with the Vault secret, only when a row younger
--    than 24 hours waits (pending, or sending claimed more than 5 minutes ago). Older rows would
--    be skipped anyway, so a backlog (e.g. while the VAPID keys are missing) stops the pings after
--    a day. Without the URL or the secret in Vault it logs a warning and sends nothing. Returns the
--    pg_net request id, or null when nothing was sent.
create or replace function private.ping_push_send()
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (
    select 1
    from public.notifications n
    where n.push_wanted
      and n.push_status in ('pending', 'sending')
      and (n.push_status = 'pending' or n.push_claimed_at < now() - interval '5 minutes')
      and n.created_at > now() - interval '24 hours'
  ) then
    return null;
  end if;

  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'push_send_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'push_send_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    raise warning 'proofy push: Vault push_send_url or push_send_secret is missing; push-send not pinged';
    return null;
  end if;

  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'x-proofy-secret', v_secret
    ),
    -- pg_net waits in the background (the tick does not block). A normal run takes seconds; a
    -- run where every push times out can approach the 150 s Edge Function limit (claims stop
    -- after 20 s, but the last batch of 100 rows still runs, 10 at a time, up to 10 s each). A
    -- pg_net timeout only means the reply is not recorded; the function keeps running.
    timeout_milliseconds := 120000
  );
end;
$$;

-- 8. The tick (from 20261225000000_notifications.sql) with the push ping before the heartbeat. The
--    ping never blocks the heartbeat; its error is logged as a warning (it is not a numbered step).
create or replace function private.tick()
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_failed_before_lock boolean := false;
  v_error_step smallint;
  v_error text;
  v_error_at timestamptz;
  v_step_error text;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('proofy.tick')) then
    return;
  end if;

  -- Step 1: group weeks and sessions. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_1_sessions();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 1;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 1;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 2: pending time zones. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_2_time_zones();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 2;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 2;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 3: close due votes. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_3_close_votes();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 3;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 3;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 4: stamp misses. A returned error counts as a failure, like a raised one.
  begin
    v_step_error := private.tick_step_4_misses();
    if v_step_error is not null then
      v_failed_before_lock := true;
      v_error_step := 4;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    v_failed_before_lock := true;
    v_error_step := 4;
    v_error := sqlerrm;
    v_error_at := now();
  end;

  -- Step 5: lock due weeks. Skipped when any of steps 1 to 4 failed (AD-17).
  if not v_failed_before_lock then
    begin
      v_step_error := private.lock_due_weeks();
      if v_step_error is not null then
        v_error_step := 5;
        v_error := v_step_error;
        v_error_at := now();
      end if;
    exception when others then
      v_error_step := 5;
      v_error := sqlerrm;
      v_error_at := now();
    end;
  end if;

  -- Step 6: nudges and reminders (Epic 6).

  -- Step 7: notification retention (30 days). Always runs; never blocks another step.
  begin
    v_step_error := private.tick_step_7_retention();
    if v_step_error is not null and v_error_step is null then
      v_error_step := 7;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    if v_error_step is null then
      v_error_step := 7;
      v_error := sqlerrm;
      v_error_at := now();
    end if;
  end;

  -- Push: ping push-send when rows wait (Story 6.3). Never blocks the heartbeat.
  begin
    perform private.ping_push_send();
  exception when others then
    raise warning 'proofy tick: ping_push_send failed: %', sqlerrm;
  end;

  -- Step 8: heartbeat. Always runs.
  begin
    perform private.tick_step_8_heartbeat(v_error_step, v_error, v_error_at);
  exception when others then
    raise warning 'proofy tick: heartbeat failed: %', sqlerrm;
  end;
end;
$$;

-- 9. Grants (AD-16). Nothing here is a client RPC.
revoke execute on function private.push_send_secret_ok(text) from public, anon, authenticated;
revoke execute on function private.set_push_send_url(text) from public, anon, authenticated;
revoke execute on function private.claim_push_batch(integer, uuid[]) from public, anon, authenticated;
revoke execute on function private.finish_push(uuid, text, uuid[]) from public, anon, authenticated;
revoke execute on function private.ping_push_send() from public, anon, authenticated;
revoke execute on function private.tick() from public, anon, authenticated;
