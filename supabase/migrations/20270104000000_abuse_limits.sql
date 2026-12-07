-- Story 7.3: abuse limits (NFR20, AD-14, AD-16, AD-19).
--
-- 1. private.rate_cap(key): the one place the RPC and upload caps live, as named constants, so a
--    single migration can change them.
-- 2. The four capped RPCs, each copied whole from its latest migration with only the cap added,
--    raised as `rate_limited` before any write:
--    create_invite (20261117200000_invites.sql): more than 20 unexpired invites in the group;
--    set_reminders (20261227000000_reminders.sql): more than 10 reminders on one habit or task;
--    post_checkin (20261230000000_overtaken.sql): more than 30 new check-ins by the member in their
--      member-local day of received_at (an idempotent retry of an existing id is never capped);
--      DETAIL `{"retry_at": <next member-local midnight>}` lets the outbox hold the photo;
--    create_challenge (20261229000000_vote_notifications.sql): more than 20 challenges opened by
--      the member in the last 24 h.
-- 3. Uploads: private.can_upload_checkin_photo (20261201000000_checkins.sql) also refuses a caller
--    who already owns 80 or more `checkins` objects created in the last 24 h; both buckets get
--    their size and MIME limits set again (checkins 1 MB, avatars 200 KB, image/webp only), so
--    existing projects match config.toml.
-- 4. Two indexes for the cap counts.
--
-- Additive and backward compatible: same signatures and return types; the previous app version
-- only meets `rate_limited` above the caps.

-- 1. Caps ------------------------------------------------------------------------------------------
create or replace function private.rate_cap(p_key text)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
begin
  case p_key
    when 'open_invites_per_group' then return 20;
    when 'reminders_per_commitment' then return 10;
    when 'checkins_per_member_day' then return 30;
    when 'challenges_per_member_24h' then return 20;
    when 'checkin_uploads_per_member_24h' then return 80;
    else raise exception 'unknown_rate_cap: %', p_key;
  end case;
end;
$$;

-- Called only from definer functions and the upload helper (definer): no role executes it directly.
revoke execute on function private.rate_cap(text) from public, anon, authenticated, service_role;

-- 2. Indexes for the counts ------------------------------------------------------------------------
create index if not exists checkins_user_id_received_at_idx
  on public.checkins (user_id, received_at);
create index if not exists challenges_challenger_id_opened_at_idx
  on public.challenges (challenger_id, opened_at);

-- 3. RPCs ------------------------------------------------------------------------------------------

-- create_invite, from 20261117200000_invites.sql.
create or replace function public.create_invite(p_group_id uuid, p_new boolean default false)
returns table (code text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_attempt integer := 0;
  v_code text;
  v_expires_at timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.memberships m
    where m.group_id = p_group_id and m.user_id = v_uid and m.ended_at is null
  ) then
    raise exception 'not_member';
  end if;

  if not exists (
    select 1 from public.memberships m
    where m.group_id = p_group_id and m.user_id = v_uid and m.ended_at is null and m.role = 'admin'
  ) then
    raise exception 'not_admin';
  end if;

  if not coalesce(p_new, false) then
    select i.code, i.expires_at into v_code, v_expires_at
    from public.invites i
    where i.group_id = p_group_id
      and i.expires_at > v_now
    order by i.expires_at desc, i.created_at desc
    limit 1;
    if v_code is not null then
      code := v_code;
      expires_at := v_expires_at;
      return next;
      return;
    end if;
  end if;

  -- Story 7.3: at most rate_cap('open_invites_per_group') unexpired invites per group; checked
  -- only on the path that inserts, before the insert.
  if (
    select pg_catalog.count(*)
    from public.invites i
    where i.group_id = p_group_id
      and i.expires_at > v_now
  ) >= private.rate_cap('open_invites_per_group') then
    raise exception 'rate_limited';
  end if;

  loop
    v_attempt := v_attempt + 1;
    begin
      insert into public.invites (group_id, code, created_by, expires_at, created_at)
      values (p_group_id, private.generate_invite_code(), v_uid, v_now + interval '7 days', v_now)
      returning invites.code, invites.expires_at into v_code, v_expires_at;
      code := v_code;
      expires_at := v_expires_at;
      return next;
      return;
    exception when unique_violation then
      if v_attempt >= 10 then
        raise;
      end if;
    end;
  end loop;
end;
$$;

revoke execute on function public.create_invite(uuid, boolean) from public, anon;
grant execute on function public.create_invite(uuid, boolean) to authenticated;

-- set_reminders, from 20261227000000_reminders.sql.
create or replace function public.set_reminders(p_commitment_id uuid, p_times time[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_c public.commitments;
  v_times time[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  select c.* into v_c
  from public.commitments c
  where c.id = p_commitment_id
  for update;

  if v_c.id is null
     or v_c.user_id <> v_uid
     or not exists (
       select 1 from public.memberships m
       where m.id = v_c.membership_id
         and m.user_id = v_uid
         and m.group_id = v_c.group_id
         and m.ended_at is null
     ) then
    raise exception 'not_member';
  end if;

  if v_c.kind = 'commitment' and not private.commitment_is_active(v_c) then
    raise exception 'commitment_ended';
  end if;

  if v_c.kind = 'task' and not exists (
    select 1 from public.sessions s
    where s.commitment_id = v_c.id
      and s.ends_at > now()
  ) then
    raise exception 'commitment_ended';
  end if;

  select coalesce(pg_catalog.array_agg(x.t order by x.t), '{}'::time[]) into v_times
  from (
    select distinct pg_catalog.make_time(
      extract(hour from t)::integer, extract(minute from t)::integer, 0) as t
    from pg_catalog.unnest(coalesce(p_times, '{}'::time[])) as u(t)
    where t is not null
  ) x;

  if pg_catalog.cardinality(v_times) > private.rate_cap('reminders_per_commitment') then
    raise exception 'rate_limited';
  end if;

  delete from public.reminders r
  where r.commitment_id = v_c.id
    and not (r.local_time = any (v_times));

  -- created_at from now() (not the column default), so the step 6 "created before the fire time"
  -- rule follows the same clock as the tick.
  insert into public.reminders (group_id, membership_id, commitment_id, local_time, created_at, updated_at)
  select v_c.group_id, v_c.membership_id, v_c.id, t, now(), now()
  from pg_catalog.unnest(v_times) as u(t)
  on conflict (commitment_id, local_time) do nothing;
end;
$$;

revoke execute on function public.set_reminders(uuid, time[]) from public, anon, authenticated;
grant execute on function public.set_reminders(uuid, time[]) to authenticated;

-- post_checkin, from 20261230000000_overtaken.sql.
create or replace function public.post_checkin(
  p_id uuid,
  p_commitment_id uuid,
  p_captured_at timestamptz,
  p_caption text default null
)
returns table (
  checkin_id uuid,
  session_id uuid,
  counted boolean,
  is_late boolean,
  done_count integer,
  target integer,
  weekly_points integer,
  rank integer,
  passed_user_ids uuid[]
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_caption text;
  v_existing public.checkins;
  v_c public.commitments;
  v_membership_id uuid;
  v_received timestamptz;
  v_counted timestamptz;
  v_tz text;
  v_week date;
  v_version public.commitment_versions;
  v_lock_at timestamptz;
  v_session_id uuid;
  v_is_late boolean;
  v_before jsonb := '{}'::jsonb;
  v_before_rank integer;
  v_points integer;
  v_rank integer;
  v_passed uuid[] := '{}'::uuid[];
  v_session_status text;
  v_group_name text;
  v_passer_name text;
  v_day_tz text;
  v_day date;
  v_day_start timestamptz;
  v_day_end timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if p_id is null or p_commitment_id is null or p_captured_at is null then
    raise exception 'invalid_checkin';
  end if;

  v_caption := nullif(pg_catalog.regexp_replace(p_caption, '^\s+|\s+$', '', 'g'), '');

  -- The commitment's lock first, so a concurrent post to it (same id or not) waits here.
  select c.* into v_c
  from public.commitments c
  where c.id = p_commitment_id
  for update;

  select ck.* into v_existing from public.checkins ck where ck.id = p_id;
  if found then
    if v_existing.user_id = v_uid
       and v_existing.commitment_id = p_commitment_id
       and v_existing.captured_at = p_captured_at
       and v_existing.caption is not distinct from v_caption then
      select w.week_start into v_week
      from private.member_current_week(v_existing.user_id, v_existing.counted_at) w;
      select r.weekly_points, r.rank into v_points, v_rank
      from private.group_ranking(v_existing.group_id, v_week) r
      where r.user_id = v_uid;
      return query
      select v_existing.id, v_existing.session_id, v_existing.session_id is not null,
             v_existing.is_late, x.done_count, x.target, v_points, v_rank, '{}'::uuid[]
      from private.checkin_counts(v_existing.commitment_id, v_week) x;
      return;
    end if;
    raise exception 'checkin_conflict';
  end if;

  if v_caption is not null and pg_catalog.char_length(v_caption) > 80 then
    raise exception 'invalid_caption';
  end if;

  v_received := now();
  if p_captured_at > v_received + interval '1 minute' then
    raise exception 'bad_capture_time';
  end if;
  v_counted := case
    when v_received - p_captured_at <= interval '10 minutes' then v_received
    else p_captured_at
  end;

  if v_c.id is null then
    raise exception 'commitment_ended';
  end if;

  -- FOR SHARE: a leave or removal of this membership waits until the post is done.
  select m.id into v_membership_id
  from public.memberships m
  where m.group_id = v_c.group_id
    and m.user_id = v_uid
    and m.ended_at is null
  for share;

  if v_membership_id is null then
    raise exception 'not_member';
  end if;

  if v_c.user_id <> v_uid or v_c.membership_id <> v_membership_id then
    raise exception 'commitment_ended';
  end if;

  select w.week_start, w.time_zone into v_week, v_tz
  from private.member_current_week(v_uid, v_counted) w;

  if v_c.kind = 'task' then
    if not exists (
      select 1 from public.sessions s
      where s.commitment_id = v_c.id and s.week_start = v_week
    ) then
      raise exception 'commitment_ended';
    end if;
  else
    if v_c.ends_after_week_start is not null and v_c.ends_after_week_start < v_week then
      raise exception 'commitment_ended';
    end if;
    select cv.* into v_version
    from public.commitment_versions cv
    where cv.commitment_id = v_c.id
      and cv.effective_week_start <= v_week
    order by cv.effective_week_start desc
    limit 1;
    if v_version.id is null or (v_version.end_date is not null and v_version.end_date < v_week) then
      raise exception 'commitment_ended';
    end if;
  end if;

  -- The week's lock (Epic 4 A9): private.week_lock_at, and a week already locked by tick step 5
  -- (group_weeks.locked_at set) refuses too.
  v_lock_at := private.week_lock_at(v_c.group_id, v_week);
  if v_received >= v_lock_at
     or exists (
       select 1 from public.group_weeks gw
       where gw.group_id = v_c.group_id
         and gw.week_start = v_week
         and gw.locked_at is not null
     ) then
    raise exception 'week_locked'
      using detail = pg_catalog.json_build_object(
        'lock_at', v_lock_at,
        'time_zone', private.group_time_zone(v_c.group_id, v_week)
      )::text;
  end if;

  -- Story 7.3: at most rate_cap('checkins_per_member_day') new check-ins per member in their
  -- member-local day of received_at, across every group (an idempotent retry returned above). The
  -- day's end goes back as DETAIL so the outbox holds the photo until then.
  select w.time_zone into v_day_tz
  from private.member_current_week(v_uid, v_received) w;
  v_day := (v_received at time zone v_day_tz)::date;
  v_day_start := v_day::timestamp at time zone v_day_tz;
  v_day_end := (v_day + 1)::timestamp at time zone v_day_tz;
  if (
    select pg_catalog.count(*)
    from public.checkins ck
    where ck.user_id = v_uid
      and ck.received_at >= v_day_start
      and ck.received_at < v_day_end
  ) >= private.rate_cap('checkins_per_member_day') then
    raise exception 'rate_limited'
      using detail = pg_catalog.json_build_object('retry_at', v_day_end)::text;
  end if;

  if (
    select count(distinct o.name)
    from storage.objects o
    where o.bucket_id = 'checkins'
      and o.owner_id = v_uid::text
      and o.name in (
        v_c.group_id::text || '/' || p_id::text || '/1080.webp',
        v_c.group_id::text || '/' || p_id::text || '/360.webp'
      )
  ) < 2 then
    raise exception 'photo_missing';
  end if;

  -- Session matching (FR-14): the commitment's session whose [starts_at, ends_at) contains
  -- counted_at and that is not done yet, ended or miss-stamped ones included. Times per week: at
  -- most one counted check-in per member-local day; frozen rows are skipped and a row without a
  -- pending freeze is preferred (then the lowest slot). Fixed days and tasks: a frozen matched
  -- session refuses the post (session_frozen); a non-frozen one is preferred if several match.
  if v_c.kind = 'commitment' and v_c.schedule_type = 'times_per_week'
     and exists (
       select 1
       from private.counted_checkins(v_c.membership_id, v_week) k
       where k.commitment_id = v_c.id
         and (k.counted_at at time zone v_tz)::date = (v_counted at time zone v_tz)::date
     ) then
    v_session_id := null;
  elsif v_c.kind = 'commitment' and v_c.schedule_type = 'times_per_week' then
    select s.id into v_session_id
    from public.sessions s
    where s.commitment_id = v_c.id
      and s.starts_at <= v_counted
      and v_counted < s.ends_at
      and private.session_status(s) not in ('done', 'frozen')
    order by
      exists (
        select 1 from public.freeze_requests f
        where f.session_id = s.id and f.status = 'pending'
      ),
      s.slot
    limit 1;
  else
    select s.id, private.session_status(s) into v_session_id, v_session_status
    from public.sessions s
    where s.commitment_id = v_c.id
      and s.starts_at <= v_counted
      and v_counted < s.ends_at
      and private.session_status(s) <> 'done'
    order by private.session_status(s) = 'frozen', s.slot
    limit 1;
    if v_session_status = 'frozen' then
      raise exception 'session_frozen';
    end if;
  end if;

  v_is_late := v_received - p_captured_at > interval '10 minutes'
    or (p_captured_at at time zone v_tz)::date <> (v_received at time zone v_tz)::date;

  -- The ranking before the post: only an on-time post that completes a session can pass anyone.
  if v_session_id is not null and v_counted = v_received then
    select coalesce(pg_catalog.jsonb_object_agg(r.user_id::text, r.rank), '{}'::jsonb)
      into v_before
    from private.group_ranking(v_c.group_id, v_week) r
    where r.rank is not null;
    v_before_rank := (v_before ->> v_uid::text)::integer;
  end if;

  insert into public.checkins
    (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at,
     is_late, caption)
  values
    (p_id, v_c.group_id, v_uid, v_c.id, v_session_id, p_captured_at, v_received, v_counted,
     v_is_late, v_caption);

  -- A check-in on a session with a pending freeze withdraws that request (Story 5.4, AD-6).
  if v_session_id is not null then
    update public.freeze_requests f
    set status = 'withdrawn',
        closed_at = now()
    where f.session_id = v_session_id
      and f.status = 'pending';
  end if;

  select r.weekly_points, r.rank into v_points, v_rank
  from private.group_ranking(v_c.group_id, v_week) r
  where r.user_id = v_uid;

  if v_rank is not null and v_before <> '{}'::jsonb then
    select coalesce(pg_catalog.array_agg(r.user_id order by r.rank, r.user_id), '{}'::uuid[])
      into v_passed
    from private.group_ranking(v_c.group_id, v_week) r
    where r.user_id <> v_uid
      and v_before ? r.user_id::text
      and (v_before_rank is null or (v_before ->> r.user_id::text)::integer < v_before_rank)
      and (r.rank is null or r.rank > v_rank);
  end if;

  -- Story 6.7: one `overtaken` row per passed member, at most one per group per recipient-local
  -- day (the dedupe key holds the date in the recipient's applied zone at received_at).
  if pg_catalog.cardinality(v_passed) > 0 then
    select g.name into v_group_name from public.groups g where g.id = v_c.group_id;
    select p.display_name into v_passer_name from public.profiles p where p.id = v_uid;

    perform private.queue_notification(
      x.recipient_id, v_c.group_id, 'overtaken', null, null, v_week, null, null,
      pg_catalog.jsonb_build_object('group_name', v_group_name, 'passer_name', v_passer_name),
      'overtaken:' || v_c.group_id::text || ':' || x.recipient_id::text || ':'
        || pg_catalog.to_char((v_received at time zone w.time_zone)::date, 'YYYY-MM-DD')
    )
    from pg_catalog.unnest(v_passed) as x(recipient_id)
    cross join lateral private.member_current_week(x.recipient_id, v_received) w;
  end if;

  return query
  select p_id, v_session_id, v_session_id is not null, v_is_late, x.done_count, x.target,
         v_points, v_rank, v_passed
  from private.checkin_counts(v_c.id, v_week) x;
end;
$$;

revoke execute on function public.post_checkin(uuid, uuid, timestamptz, text) from public, anon;
grant execute on function public.post_checkin(uuid, uuid, timestamptz, text) to authenticated;

-- create_challenge, from 20261229000000_vote_notifications.sql.
create or replace function public.create_challenge(p_checkin_id uuid)
returns table (challenge_id uuid, status text, closes_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_checkin public.checkins;
  v_members integer;
  v_lock_at timestamptz;
  v_now timestamptz := now();
  v_id uuid;
  v_params jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  select c.* into v_checkin
  from public.checkins c
  where c.id = p_checkin_id
  for update;

  if v_checkin.id is null or not private.is_current_member(v_checkin.group_id, v_uid) then
    raise exception 'not_member';
  end if;

  select pg_catalog.count(*)::integer into v_members
  from public.memberships m
  where m.group_id = v_checkin.group_id
    and m.ended_at is null;

  if v_members < 2 then
    raise exception 'group_waiting';
  end if;

  if not private.is_current_member(v_checkin.group_id, v_checkin.user_id) then
    raise exception 'not_member';
  end if;

  if v_checkin.user_id = v_uid then
    raise exception 'own_checkin';
  end if;

  if exists (select 1 from public.challenges ch where ch.checkin_id = v_checkin.id) then
    raise exception 'already_challenged';
  end if;

  if v_now >= v_checkin.received_at + interval '24 hours' then
    raise exception 'challenge_expired';
  end if;

  v_lock_at := private.checkin_lock_at(v_checkin.id);
  if v_now >= v_lock_at then
    raise exception 'week_locked';
  end if;

  -- Story 7.3: at most rate_cap('challenges_per_member_24h') challenges opened by the caller in
  -- the last 24 hours.
  if (
    select pg_catalog.count(*)
    from public.challenges ch
    where ch.challenger_id = v_uid
      and ch.opened_at > v_now - interval '24 hours'
  ) >= private.rate_cap('challenges_per_member_24h') then
    raise exception 'rate_limited';
  end if;

  begin
    insert into public.challenges
      (group_id, checkin_id, challenger_id, subject_user_id, opened_at, closes_at)
    values
      (v_checkin.group_id, v_checkin.id, v_uid, v_checkin.user_id, v_now,
       least(v_now + interval '24 hours', v_lock_at))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'already_challenged';
  end;

  if v_members = 2 then
    perform private.close_vote(v_id);
  else
    -- Story 6.6: every eligible voter gets one `votes_to_cast` row.
    select pg_catalog.jsonb_build_object(
             'group_name', (select g.name from public.groups g where g.id = v_checkin.group_id),
             'challenger_name', (select p.display_name from public.profiles p where p.id = v_uid),
             'owner_name',
               (select p.display_name from public.profiles p where p.id = v_checkin.user_id),
             'activity_name',
               coalesce(case when cm.kind = 'task' then cm.name end, pa.name, ga.custom_name)
           )
      into v_params
    from public.commitments cm
    left join public.group_activities ga on ga.id = cm.group_activity_id
    left join public.preset_activities pa on pa.key = ga.preset_key
    where cm.id = v_checkin.commitment_id;

    perform private.queue_notification(
      m.user_id, v_checkin.group_id, 'votes_to_cast', 'challenge', v_id, null, null, null,
      v_params,
      'votes:challenge:' || v_id::text || ':' || m.user_id::text
    )
    from public.memberships m
    where m.group_id = v_checkin.group_id
      and m.ended_at is null
      and private.challenge_voter_eligible(v_id, m.user_id);
  end if;

  return query
  select ch.id, ch.status, ch.closes_at
  from public.challenges ch
  where ch.id = v_id;
end;
$$;

revoke execute on function public.create_challenge(uuid) from public, anon;
grant execute on function public.create_challenge(uuid) to authenticated;

-- 4. Uploads ---------------------------------------------------------------------------------------

-- can_upload_checkin_photo, from 20261201000000_checkins.sql (the checkins INSERT policy calls it).
create or replace function private.can_upload_checkin_photo(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.group_id is not null
       and private.is_member(p.group_id)
       and not exists (select 1 from public.checkins c where c.id = p.checkin_id)
       -- Story 7.3: fewer than rate_cap('checkin_uploads_per_member_24h') objects the caller
       -- owns in this bucket created in the last 24 hours.
       and (
         select pg_catalog.count(*)
         from storage.objects o
         where o.bucket_id = 'checkins'
           and o.owner_id = (select auth.uid())::text
           and o.created_at > pg_catalog.now() - interval '24 hours'
       ) < private.rate_cap('checkin_uploads_per_member_24h')
     from private.checkin_photo_path(p_name) p),
    false
  );
$$;

revoke execute on function private.can_upload_checkin_photo(text) from public, anon, authenticated;
grant execute on function private.can_upload_checkin_photo(text) to authenticated;

-- Bucket limits (also declared in supabase/config.toml). The Storage API enforces them on upload.
update storage.buckets
set file_size_limit = 1048576,
    allowed_mime_types = array['image/webp']
where id = 'checkins';

update storage.buckets
set file_size_limit = 204800,
    allowed_mime_types = array['image/webp']
where id = 'avatars';
