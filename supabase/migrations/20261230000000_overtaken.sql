-- Overtaken alert (Story 6.7, FR-28, AD-10).
--
-- public.post_checkin already works out who an on-time post passed on this week's leaderboard
-- (`passed_user_ids`, Story 4.1: members strictly ahead of the poster before the post and strictly
-- behind after it). It now queues one `overtaken` notification per passed member through
-- private.queue_notification in the same transaction:
--   target null/null, week_start = the check-in's week, no session or reminder id
--   params {group_name, passer_name} (never a caption, photo or reason)
--   dedupe_key `overtaken:{group_id}:{recipient_id}:{recipient_local_date}`, the date in the
--   recipient's applied zone (private.member_current_week) at the post's received_at, so a member
--   hears at most once per group per local day (the first passer is named); a pass in another
--   group the same day still writes.
-- A post counted at captured_at (late by more than 10 minutes), an extra, a group of one, an
-- unscored member and an idempotent replay pass nobody, so they write nothing; rank changes outside
-- post_checkin (rulings, overturns, freezes) never do.
--
-- Epic 4 A9 (deferred): the lock check now reads private.week_lock_at, and after the commitment
-- lock a week whose group_weeks.locked_at is set refuses with week_locked too (this narrows the
-- post-vs-lock race, it does not close it: v_received is the transaction start).
--
-- Additive only: post_checkin replaced in place with the same signature and return shape, copied
-- whole from 20261219000000_freeze_requests.sql with every earlier side effect kept (session
-- matching, frozen rules, freeze withdrawal, return values, replay shape). No public schema change.
-- The routine calls now() unqualified on purpose (pgTAP re-points its search_path at
-- test_overrides so tests.freeze_time moves the clock).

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
