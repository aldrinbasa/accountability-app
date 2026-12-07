-- Storage clean-up and photo retention (Story 7.1, NFR10, NFR20, UX-DR136, AD-1, AD-7, AD-9, AD-16).
--
-- Photos are deleted through a queue, never directly: SQL only decides WHAT goes and records it in
-- private.storage_deletions; the Edge Function `storage-cleanup` deletes the objects through the
-- Storage API (hosted Storage refuses deletes on storage.objects from SQL). Three producers:
--   retention_1080  tick step 7: the 1080 rendition of a check-in captured 90 or more days ago,
--                   stamping checkins.full_pruned_at (Story 3.2's column) in the same statement.
--                   The 360 rendition is kept for the life of the check-in. At most 500 per tick.
--   orphan          tick step 7: a well-formed object older than 7 days that nothing points at:
--                   in `checkins`, one whose {checkin_id} has no checkins row (an upload whose
--                   post_checkin never ran); in `avatars`, one that is not its owner's current
--                   profiles.avatar_path (a replaced photo). At most 500 per bucket per tick.
--   group_deleted   private.end_membership, in the transaction that deletes the group (its last
--                   member left): every object under {group_id}/ in `checkins`.
-- A path is queued once (unique bucket + path, every insert `on conflict do nothing`), so every
-- producer is safe to re-run. The tick pings storage-cleanup through pg_net only when a row is due,
-- with the Vault secret `storage_cleanup_secret` (generated here, server side; the function checks
-- it over its own database connection, the push-send pattern of Story 6.3). The function's URL is
-- written to Vault (`storage_cleanup_url`) by CI after the migrations.
--
-- Additive only: one private table, a partial index on checkins, a Vault secret, new private
-- functions; tick_step_7_retention, end_membership and tick redefined in place with the same
-- signatures. No public schema change. The routines call now() unqualified on purpose (pgTAP
-- re-points their search_path at test_overrides so tests.freeze_time moves the clock).

-- 1. The queue. No client access at all (AD-16).
create table private.storage_deletions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  bucket text not null,
  -- The object name inside the bucket, e.g. {group_id}/{checkin_id}/1080.webp.
  path text not null,
  reason text not null
    constraint storage_deletions_reason_check
    check (reason in ('retention_1080', 'orphan', 'group_deleted')),
  queued_at timestamptz not null default pg_catalog.now(),
  done_at timestamptz null,
  attempts integer not null default 0,
  last_error text null,
  next_attempt_at timestamptz not null default pg_catalog.now(),
  constraint storage_deletions_bucket_path_key unique (bucket, path)
);

create index storage_deletions_due_idx
  on private.storage_deletions (next_attempt_at)
  where done_at is null;

alter table private.storage_deletions enable row level security;
revoke all on table private.storage_deletions from public, anon, authenticated;

-- 2. Retention looks for check-ins not yet pruned, oldest capture first.
create index if not exists checkins_unpruned_captured_at_idx
  on public.checkins (captured_at)
  where full_pruned_at is null;

-- 3. The shared secret, generated once (two random UUIDs, 64 hex characters) and kept on re-runs.
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets s where s.name = 'storage_cleanup_secret') then
    perform vault.create_secret(
      pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
        || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
      'storage_cleanup_secret',
      'Shared secret the tick sends to the storage-cleanup Edge Function (Story 7.1)'
    );
  end if;
end;
$$;

-- 4. The function's secret check. False for null, empty or a mismatch, and when the secret is
--    missing.
create or replace function private.storage_cleanup_secret_ok(p_secret text)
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
      where s.name = 'storage_cleanup_secret'
        and s.decrypted_secret = p_secret
    );
$$;

-- 5. CI writes the function URL (https://<ref>.supabase.co/functions/v1/storage-cleanup) after the
--    migrations. Anything else raises invalid_storage_cleanup_url and changes nothing.
create or replace function private.set_storage_cleanup_url(p_url text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_url is null or p_url !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?/functions/v1/storage-cleanup$' then
    raise exception 'invalid_storage_cleanup_url';
  end if;

  select s.id into v_id from vault.decrypted_secrets s where s.name = 'storage_cleanup_url';
  if v_id is null then
    perform vault.create_secret(p_url, 'storage_cleanup_url', 'storage-cleanup Edge Function URL (Story 7.1)');
  else
    perform vault.update_secret(v_id, p_url);
  end if;
end;
$$;

-- 6. Retention: up to 500 check-ins captured 90 or more days ago and not yet pruned (oldest first)
--    get full_pruned_at = now() and their 1080 object queued, in one statement. Rows another
--    transaction holds are skipped (a later tick takes them). Returns the number stamped.
create or replace function private.enqueue_retention_deletions()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  with picked as (
    select c.id
    from public.checkins c
    where c.full_pruned_at is null
      and c.captured_at <= now() - interval '90 days'
    order by c.captured_at, c.id
    limit 500
    for update of c skip locked
  ),
  stamped as (
    update public.checkins c
    set full_pruned_at = now()
    from picked
    where c.id = picked.id
    returning c.id, c.group_id
  ),
  queued as (
    insert into private.storage_deletions (bucket, path, reason)
    select 'checkins', s.group_id::text || '/' || s.id::text || '/1080.webp', 'retention_1080'
    from stamped s
    on conflict (bucket, path) do nothing
    returning 1
  )
  -- The insert runs whether or not it is read (a data-modifying CTE always runs).
  select pg_catalog.count(*)::integer into v_count from stamped;

  return v_count;
end;
$$;

-- 7. Orphans: well-formed objects older than 7 days that nothing points at, up to 500 per bucket
--    per tick (oldest first), never one already queued. A younger object is never touched, so an
--    outbox upload waiting for post_checkin is safe. Returns the number queued.
create or replace function private.enqueue_orphan_deletions()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_checkins integer;
  v_avatars integer;
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  -- `checkins`: {group_id}/{checkin_id}/{1080|360}.webp with no checkins row of that id in that
  -- group.
  with orphans as (
    select o.bucket_id, o.name
    from storage.objects o
    where o.bucket_id = 'checkins'
      and o.created_at <= now() - interval '7 days'
      and o.name ~ ('^' || v_uuid || '/' || v_uuid || '/(1080|360)\.webp$')
      and not exists (
        select 1
        from public.checkins c
        where c.id = case
          when o.name ~ ('^' || v_uuid || '/' || v_uuid || '/')
            then pg_catalog.split_part(o.name, '/', 2)::uuid
        end
          and c.group_id = case
            when o.name ~ ('^' || v_uuid || '/' || v_uuid || '/')
              then pg_catalog.split_part(o.name, '/', 1)::uuid
          end
      )
      and not exists (
        select 1 from private.storage_deletions d
        where d.bucket = o.bucket_id and d.path = o.name
      )
    order by o.created_at, o.name
    limit 500
  ),
  queued as (
    insert into private.storage_deletions (bucket, path, reason)
    select x.bucket_id, x.name, 'orphan'
    from orphans x
    on conflict (bucket, path) do nothing
    returning 1
  )
  select pg_catalog.count(*)::integer into v_checkins from queued;

  -- `avatars`: {user_id}/{version}.webp that is not the owner's current avatar_path.
  with orphans as (
    select o.bucket_id, o.name
    from storage.objects o
    where o.bucket_id = 'avatars'
      and o.created_at <= now() - interval '7 days'
      and private.avatar_path_owner(o.name) is not null
      and not exists (
        select 1
        from public.profiles p
        where p.id = private.avatar_path_owner(o.name)
          and p.avatar_path = o.name
      )
      and not exists (
        select 1 from private.storage_deletions d
        where d.bucket = o.bucket_id and d.path = o.name
      )
    order by o.created_at, o.name
    limit 500
  ),
  queued as (
    insert into private.storage_deletions (bucket, path, reason)
    select x.bucket_id, x.name, 'orphan'
    from orphans x
    on conflict (bucket, path) do nothing
    returning 1
  )
  select pg_catalog.count(*)::integer into v_avatars from queued;

  return v_checkins + v_avatars;
end;
$$;

-- 8. A deleted group's photos: every object under {group_id}/ in `checkins`, whatever its age.
--    Called by private.end_membership right before it deletes the group. Returns the number queued.
create or replace function private.enqueue_group_deletions(p_group_id uuid)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_group_id is null then
    return 0;
  end if;

  with queued as (
    insert into private.storage_deletions (bucket, path, reason)
    select o.bucket_id, o.name, 'group_deleted'
    from storage.objects o
    where o.bucket_id = 'checkins'
      and pg_catalog.starts_with(o.name, p_group_id::text || '/')
    on conflict (bucket, path) do nothing
    returning 1
  )
  select pg_catalog.count(*)::integer into v_count from queued;

  return v_count;
end;
$$;

-- 9. Claim up to p_limit (1 to 200) due rows: not done, next_attempt_at reached, fewer than 10
--    attempts; oldest due first. Rows another run holds are skipped (skip locked). Claiming counts
--    the attempt (attempts + 1) and leases the row for 10 minutes (next_attempt_at moves on), so a
--    run that dies mid-batch still uses up an attempt and the 10-attempt cap holds (last_error then
--    says no result was recorded). First, a due orphan row whose object is referenced again (its
--    check-in was posted after all, or the avatar is the owner's current one) is dropped from the
--    queue instead of being deleted.
create or replace function private.claim_storage_deletions(p_limit integer)
returns table (id uuid, bucket text, path text, attempts integer)
language sql
security invoker
set search_path = ''
as $$
  delete from private.storage_deletions d
  where d.done_at is null
    and d.reason = 'orphan'
    and d.next_attempt_at <= now()
    and (
      (d.bucket = 'checkins'
        and d.path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
        and exists (
          select 1 from public.checkins c
          where c.id = case
            when d.path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
              then pg_catalog.split_part(d.path, '/', 2)::uuid
          end
            and c.group_id = case
              when d.path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
                then pg_catalog.split_part(d.path, '/', 1)::uuid
            end))
      or (d.bucket = 'avatars'
        and exists (
          select 1 from public.profiles p
          where p.id = private.avatar_path_owner(d.path)
            and p.avatar_path = d.path))
    );

  with picked as (
    select d.id
    from private.storage_deletions d
    where d.done_at is null
      and d.next_attempt_at <= now()
      and d.attempts < 10
    order by d.next_attempt_at, d.queued_at, d.id
    limit greatest(1, least(coalesce(p_limit, 200), 200))
    for update of d skip locked
  )
  update private.storage_deletions d
  set attempts = d.attempts + 1,
      next_attempt_at = now() + interval '10 minutes',
      -- Shown by the daily check when a run dies before it records a result.
      last_error = coalesce(d.last_error, 'claimed; no result recorded')
  from picked
  where d.id = picked.id
  returning d.id, d.bucket, d.path, d.attempts;
$$;

-- 10. Record one claimed row's outcome. p_error null: done (an object that was already gone counts
--     as done). Otherwise the error (first 1000 characters) and the next try after 1 minute,
--     5 minutes, 30 minutes, then hourly, by the attempt the claim counted; claims stop after the
--     10th attempt and the row stays for the daily check (Story 7.4). A row that is already done is
--     left alone. Returns whether a row changed.
create or replace function private.finish_storage_deletion(p_id uuid, p_error text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_error is null then
    update private.storage_deletions d
    set done_at = now(),
        last_error = null
    where d.id = p_id
      and d.done_at is null;
  else
    update private.storage_deletions d
    set last_error = pg_catalog.left(coalesce(nullif(p_error, ''), 'unknown error'), 1000),
        next_attempt_at = now() + case greatest(d.attempts, 1)
          when 1 then interval '1 minute'
          when 2 then interval '5 minutes'
          when 3 then interval '30 minutes'
          else interval '1 hour'
        end
    where d.id = p_id
      and d.done_at is null;
  end if;

  return found;
end;
$$;

-- 11. The tick's ping: one pg_net POST to storage-cleanup with the Vault secret, only when a row is
--     due (the claim filter). Without the URL or the secret in Vault it logs a warning and sends
--     nothing. Returns the pg_net request id, or null when nothing was sent.
create or replace function private.ping_storage_cleanup()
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
    from private.storage_deletions d
    where d.done_at is null
      and d.next_attempt_at <= now()
      and d.attempts < 10
  ) then
    return null;
  end if;

  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'storage_cleanup_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'storage_cleanup_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    raise warning 'proofy storage: Vault storage_cleanup_url or storage_cleanup_secret is missing; storage-cleanup not pinged';
    return null;
  end if;

  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'x-proofy-secret', v_secret
    ),
    -- pg_net waits in the background; the function stops claiming after 20 s.
    timeout_milliseconds := 120000
  );
end;
$$;

-- 12. Tick step 7 (from 20261225000000_notifications.sql): the 30-day notification prune, then the
--     retention and orphan queues. Each part runs in its own subtransaction, so one failing never
--     undoes or blocks the others; their errors come back joined (the tick records step 7).
create or replace function private.tick_step_7_retention()
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_errors text[] := '{}';
begin
  begin
    delete from public.notifications n
    where n.created_at < now() - interval '30 days';
  exception when others then
    v_errors := v_errors || ('notifications: ' || sqlerrm);
  end;

  begin
    perform private.enqueue_retention_deletions();
  exception when others then
    v_errors := v_errors || ('retention: ' || sqlerrm);
  end;

  begin
    perform private.enqueue_orphan_deletions();
  exception when others then
    v_errors := v_errors || ('orphans: ' || sqlerrm);
  end;

  if pg_catalog.cardinality(v_errors) = 0 then
    return null;
  end if;
  return pg_catalog.array_to_string(v_errors, '; ');
end;
$$;

-- 13. End a membership (from 20261229000000_vote_notifications.sql), the same body plus: when the
--     last member leaves, the group's photos are queued (group_deleted) right before the group row
--     is deleted, in the same transaction. Same signature.
create or replace function private.end_membership(p_membership_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group_id uuid;
  v_role text;
  v_next_admin uuid;
  v_member_id uuid;
  v_member_name text;
  v_actor_id uuid;
  v_actor_name text;
  v_next_admin_user uuid;
  v_next_admin_name text;
  v_vote record;
  v_eligible integer;
  v_voted integer;
  v_last_cast timestamptz;
  v_early timestamptz;
begin
  if p_reason is null or p_reason not in ('left', 'removed', 'account_deleted') then
    raise exception 'invalid_end_reason';
  end if;

  select m.group_id into v_group_id
  from public.memberships m
  where m.id = p_membership_id;

  if v_group_id is null then
    raise exception 'not_member';
  end if;

  perform 1 from public.groups g where g.id = v_group_id for update;

  -- Re-read under the group lock: another transaction may have ended this row meanwhile.
  select m.role into v_role
  from public.memberships m
  where m.id = p_membership_id
    and m.ended_at is null
  for update;

  if v_role is null then
    raise exception 'not_member';
  end if;

  update public.memberships
  set ended_at = now(),
      end_reason = p_reason,
      role = 'member'
  where id = p_membership_id;

  if not exists (
    select 1 from public.memberships m
    where m.group_id = v_group_id and m.ended_at is null
  ) then
    -- Story 7.1: the group's photos go to the storage clean-up queue first.
    perform private.enqueue_group_deletions(v_group_id);
    delete from public.groups where id = v_group_id;
    return;
  end if;

  select m.user_id, p.display_name into v_member_id, v_member_name
  from public.memberships m
  left join public.profiles p on p.id = m.user_id
  where m.id = p_membership_id;

  if p_reason = 'removed' then
    v_actor_id := coalesce(auth.uid(), v_member_id);
    select p.display_name into v_actor_name from public.profiles p where p.id = v_actor_id;
    insert into public.feed_events (group_id, kind, actor_id, subject_id, payload)
    values (v_group_id, 'member_removed', v_actor_id, v_member_id,
            pg_catalog.jsonb_build_object(
              'actor_name', v_actor_name,
              'subject_name', v_member_name,
              'membership_id', p_membership_id,
              'end_reason', p_reason));
  else
    insert into public.feed_events (group_id, kind, actor_id, payload)
    values (v_group_id, 'member_left', v_member_id,
            pg_catalog.jsonb_build_object(
              'actor_name', v_member_name,
              'membership_id', p_membership_id,
              'end_reason', p_reason));
  end if;

  if v_role = 'admin' then
    select m.id into v_next_admin
    from public.memberships m
    where m.group_id = v_group_id
      and m.ended_at is null
    order by m.joined_at, m.id
    limit 1
    for update;

    update public.memberships
    set role = 'admin'
    where id = v_next_admin;

    select m.user_id, p.display_name into v_next_admin_user, v_next_admin_name
    from public.memberships m
    left join public.profiles p on p.id = m.user_id
    where m.id = v_next_admin;

    insert into public.feed_events (group_id, kind, actor_id, subject_id, payload)
    values (v_group_id, 'admin_handover', v_member_id, v_next_admin_user,
            pg_catalog.jsonb_build_object(
              'actor_name', v_member_name,
              'subject_name', v_next_admin_name,
              'membership_id', p_membership_id,
              'end_reason', p_reason));
  end if;

  -- Story 5.6 (0): a vote of the group that is already due (its early close or deadline passed,
  -- tick step 3 has not run yet) is decided first, as step 3 would have, with every ballot still
  -- in place: a leave never cancels an outcome that was already settled.
  for v_vote in
    select x.id
    from (
      select ch.id, ch.closes_at
      from public.challenges ch
      where ch.group_id = v_group_id and ch.status = 'open' and ch.closed_at is null
        and coalesce(ch.early_close_at, ch.closes_at) <= now()
      union all
      select f.id, f.closes_at
      from public.freeze_requests f
      where f.group_id = v_group_id and f.status = 'pending' and f.closed_at is null
        and coalesce(f.early_close_at, f.closes_at) <= now()
    ) x
    order by x.closes_at, x.id
  loop
    perform private.close_vote(v_vote.id);
  end loop;

  -- Story 5.6 (1): the leaver's open challenges (challenger or check-in owner) and pending freeze
  -- requests are cancelled, naming the end reason and the leaver.
  update public.challenges ch
  set status = 'cancelled',
      closed_at = now(),
      cancel_reason = p_reason,
      cancelled_by = v_member_id
  where ch.group_id = v_group_id
    and ch.status = 'open'
    and ch.closed_at is null
    and (ch.challenger_id = v_member_id or ch.subject_user_id = v_member_id);

  update public.freeze_requests f
  set status = 'cancelled',
      closed_at = now(),
      cancel_reason = p_reason,
      cancelled_by = v_member_id
  where f.group_id = v_group_id
    and f.status = 'pending'
    and f.requester_id = v_member_id;

  -- Story 6.6: remember whose ballot is dropped below (their name now), for the result's
  -- "Ada left before it closed.".
  insert into private.vote_dropped_ballots
    (challenge_id, freeze_request_id, user_id, display_name, dropped_at)
  select v.challenge_id, v.freeze_request_id, v.voter_id, coalesce(v_member_name, ''), now()
  from public.votes v
  where v.group_id = v_group_id
    and v.voter_id = v_member_id
    and (
      exists (select 1 from public.challenges ch
              where ch.id = v.challenge_id and ch.status = 'open' and ch.closed_at is null)
      or exists (select 1 from public.freeze_requests f
                 where f.id = v.freeze_request_id and f.status = 'pending' and f.closed_at is null)
    )
  on conflict do nothing;

  -- (2) The leaver's ballots on votes still open are deleted, final or not; ballots on closed
  -- votes stay (Fair Judge counts them).
  delete from public.votes v
  where v.group_id = v_group_id
    and v.voter_id = v_member_id
    and (
      exists (select 1 from public.challenges ch
              where ch.id = v.challenge_id and ch.status = 'open' and ch.closed_at is null)
      or exists (select 1 from public.freeze_requests f
                 where f.id = v.freeze_request_id and f.status = 'pending' and f.closed_at is null)
    );

  -- (3) Every remaining open vote of the group where each current eligible voter has a ballot
  -- (none left counts) closes after the last remaining undo window, at once when that has passed.
  for v_vote in
    select x.id, x.kind
    from (
      select ch.id, 'challenge'::text as kind, ch.closes_at
      from public.challenges ch
      where ch.group_id = v_group_id and ch.status = 'open' and ch.closed_at is null
      union all
      select f.id, 'freeze'::text, f.closes_at
      from public.freeze_requests f
      where f.group_id = v_group_id and f.status = 'pending' and f.closed_at is null
    ) x
    order by x.closes_at, x.id
  loop
    if v_vote.kind = 'challenge' then
      perform 1 from public.challenges ch where ch.id = v_vote.id for update;

      select pg_catalog.count(*)::integer into v_eligible
      from public.memberships m
      where m.group_id = v_group_id
        and m.ended_at is null
        and private.challenge_voter_eligible(v_vote.id, m.user_id);

      select pg_catalog.count(*)::integer into v_voted
      from public.votes v
      where v.challenge_id = v_vote.id
        and private.challenge_voter_eligible(v_vote.id, v.voter_id);

      if v_voted >= v_eligible then
        select pg_catalog.max(v.cast_at) into v_last_cast
        from public.votes v
        where v.challenge_id = v_vote.id
          and private.challenge_voter_eligible(v_vote.id, v.voter_id);

        update public.challenges ch
        set early_close_at = least(greatest(now(), v_last_cast + interval '6 seconds'), ch.closes_at)
        where ch.id = v_vote.id
        returning ch.early_close_at into v_early;

        if v_early <= now() then
          perform private.close_vote(v_vote.id);
        end if;
      end if;
    else
      perform 1 from public.freeze_requests f where f.id = v_vote.id for update;

      select pg_catalog.count(*)::integer into v_eligible
      from public.memberships m
      where m.group_id = v_group_id
        and m.ended_at is null
        and private.freeze_voter_eligible(v_vote.id, m.user_id);

      select pg_catalog.count(*)::integer into v_voted
      from public.votes v
      where v.freeze_request_id = v_vote.id
        and private.freeze_voter_eligible(v_vote.id, v.voter_id);

      if v_voted >= v_eligible then
        select pg_catalog.max(v.cast_at) into v_last_cast
        from public.votes v
        where v.freeze_request_id = v_vote.id
          and private.freeze_voter_eligible(v_vote.id, v.voter_id);

        update public.freeze_requests f
        set early_close_at = least(greatest(now(), v_last_cast + interval '6 seconds'), f.closes_at)
        where f.id = v_vote.id
        returning f.early_close_at into v_early;

        if v_early <= now() then
          perform private.close_vote(v_vote.id);
        end if;
      end if;
    end if;
  end loop;
end;
$$;

-- 14. The tick (from 20261228000000_nudges.sql) with the storage ping after the push ping, before
--     the heartbeat. Same body otherwise.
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

  -- Step 6: reminders (Story 6.4), then the 19:00 nudge (Story 6.5). Always runs, whatever happened
  -- before it, and never blocks another step; each part runs in its own block, so one failing never
  -- stops the other; the first error is recorded as step 6 when no earlier step already recorded one.
  begin
    v_step_error := private.tick_step_6_reminders();
    if v_step_error is not null and v_error_step is null then
      v_error_step := 6;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    if v_error_step is null then
      v_error_step := 6;
      v_error := sqlerrm;
      v_error_at := now();
    end if;
  end;

  begin
    v_step_error := private.tick_step_6_nudges();
    if v_step_error is not null and v_error_step is null then
      v_error_step := 6;
      v_error := v_step_error;
      v_error_at := now();
    end if;
  exception when others then
    if v_error_step is null then
      v_error_step := 6;
      v_error := sqlerrm;
      v_error_at := now();
    end if;
  end;

  -- Step 7: notification retention (30 days) and storage queues (Story 7.1). Always runs; never
  -- blocks another step.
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

  -- Storage: ping storage-cleanup when deletions are due (Story 7.1). Never blocks the heartbeat.
  begin
    perform private.ping_storage_cleanup();
  exception when others then
    raise warning 'proofy tick: ping_storage_cleanup failed: %', sqlerrm;
  end;

  -- Step 8: heartbeat. Always runs.
  begin
    perform private.tick_step_8_heartbeat(v_error_step, v_error, v_error_at);
  exception when others then
    raise warning 'proofy tick: heartbeat failed: %', sqlerrm;
  end;
end;
$$;

-- 15. Grants (AD-16). Nothing here is a client RPC.
revoke execute on function private.storage_cleanup_secret_ok(text) from public, anon, authenticated;
revoke execute on function private.set_storage_cleanup_url(text) from public, anon, authenticated;
revoke execute on function private.enqueue_retention_deletions() from public, anon, authenticated;
revoke execute on function private.enqueue_orphan_deletions() from public, anon, authenticated;
revoke execute on function private.enqueue_group_deletions(uuid) from public, anon, authenticated;
revoke execute on function private.claim_storage_deletions(integer) from public, anon, authenticated;
revoke execute on function private.finish_storage_deletion(uuid, text) from public, anon, authenticated;
revoke execute on function private.ping_storage_cleanup() from public, anon, authenticated;
revoke execute on function private.tick_step_7_retention() from public, anon, authenticated;
revoke execute on function private.end_membership(uuid, text) from public, anon, authenticated;
revoke execute on function private.tick() from public, anon, authenticated;
