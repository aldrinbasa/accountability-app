-- Vote, result and winner notifications (Story 6.6, FR-35, AD-10, AD-17; Epic 5 retro Q2/F2).
--
-- The vote and lock routines queue their notifications through private.queue_notification in the
-- same transaction as the action (one producer path):
--   create_challenge      `votes_to_cast` (`challenge`, id) to every member current at opened_at
--                         other than the check-in's owner and the challenger; a group of two is
--                         ruled at once (no vote rows; close_vote writes the owner's result)
--   request_freeze        `votes_to_cast` (`freeze`, id) to every other current member; a solo
--                         request is approved at once and writes nothing
--   private.close_vote    `vote_results`: a challenge to the owner (role owner) and the challenger
--                         (role challenger; not in a group of two, where they ruled it themselves),
--                         target the check-in; a freeze to the requester (not on a solo request),
--                         target the request. A cancelled vote never reaches it (no result row).
--                         The ruling and freeze_result feed events and the result params carry
--                         `left_names`: the members whose ballot private.end_membership dropped
--   private.end_membership remembers each ballot it drops on a still-open vote
--                         (private.vote_dropped_ballots: who, their name at the time, when)
--   private.lock_week     `weekly_winner` (`week`, week_start) to every member current at lock_at
--                         (the week's ranked rows) when the week has winners; `winner_count`
--
-- Params hold only names, the activity name (the task's name for a task), the day label, tallies,
-- outcome, role, the group name and left_names: never a caption, photo or reason. Dedupe keys name
-- the recipient: `votes:{challenge|freeze}:{id}:{user}`, `result:{id}:{user}`,
-- `winner:{group}:{week}:{user}`.
--
-- Additive only: one private table; the five functions replaced in place with the same signatures,
-- each copied whole from its latest migration (create_challenge 20261215000000_challenges.sql;
-- request_freeze and close_vote 20261219000000_freeze_requests.sql; end_membership
-- 20261222000000_membership_votes_due.sql; lock_week 20261214000000_epic_4_retro.sql) with every
-- earlier side effect kept. No public schema change. The routines call now() unqualified on purpose
-- (pgTAP re-points their search_path at test_overrides so tests.freeze_time moves the clock).

-- 1. The ballots private.end_membership dropped from a vote still open (one row per vote and user),
--    read by close_vote for `left_names`. No client access at all.
create table private.vote_dropped_ballots (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  challenge_id uuid null references public.challenges (id) on delete cascade,
  freeze_request_id uuid null references public.freeze_requests (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The member's display name when the ballot was dropped.
  display_name text not null,
  dropped_at timestamptz not null,
  constraint vote_dropped_ballots_one_vote_check
    check (pg_catalog.num_nonnulls(challenge_id, freeze_request_id) = 1),
  constraint vote_dropped_ballots_challenge_user_key unique (challenge_id, user_id),
  constraint vote_dropped_ballots_freeze_user_key unique (freeze_request_id, user_id)
);

create index vote_dropped_ballots_user_idx on private.vote_dropped_ballots (user_id);

alter table private.vote_dropped_ballots enable row level security;
revoke all on table private.vote_dropped_ballots from public, anon, authenticated;

-- 2. Close one vote (from 20261219000000_freeze_requests.sql), the same body plus: both feed events
--    carry `left_names` (the dropped ballots' names, oldest drop first); a freeze result is queued
--    for the requester unless nobody else could vote (a solo request); a challenge result for the
--    owner and, unless the group had two members (two_person), the challenger. Same signature.
create or replace function private.close_vote(p_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_ch public.challenges;
  v_fake integer;
  v_real integer;
  v_ballots integer := 0;
  v_status text;
  v_variant text;
  v_checkin public.checkins;
  v_commitment public.commitments;
  v_activity text;
  v_fr public.freeze_requests;
  v_session public.sessions;
  v_approve integer;
  v_deny integer;
  v_miss_removed boolean;
  v_left jsonb;
  v_group_name text;
  v_title text;
  v_owner_name text;
begin
  select ch.* into v_ch
  from public.challenges ch
  where ch.id = p_id
  for update;

  if v_ch.id is null then
    select f.* into v_fr
    from public.freeze_requests f
    where f.id = p_id
    for update;

    if v_fr.id is null or v_fr.closed_at is not null or v_fr.status <> 'pending' then
      return;
    end if;

    select
      pg_catalog.count(*) filter (where v.choice = 'approve')::integer,
      pg_catalog.count(*) filter (where v.choice = 'deny')::integer
    into v_approve, v_deny
    from public.votes v
    where v.freeze_request_id = v_fr.id
      and (v.cast_at + interval '6 seconds' <= now() or now() >= v_fr.closes_at);

    v_status := case when v_approve >= v_deny then 'approved' else 'denied' end;

    select s.* into v_session from public.sessions s where s.id = v_fr.session_id;
    v_miss_removed := v_status = 'approved' and v_session.miss_recorded_at is not null;

    update public.freeze_requests
    set status = v_status,
        closed_at = now()
    where id = v_fr.id;

    select cm.* into v_commitment from public.commitments cm where cm.id = v_fr.commitment_id;
    select coalesce(pa.name, ga.custom_name) into v_activity
    from public.group_activities ga
    left join public.preset_activities pa on pa.key = ga.preset_key
    where ga.id = v_commitment.group_activity_id;

    select coalesce(pg_catalog.jsonb_agg(d.display_name order by d.dropped_at, d.display_name),
                    '[]'::jsonb)
      into v_left
    from private.vote_dropped_ballots d
    where d.freeze_request_id = v_fr.id
      and d.display_name <> '';

    insert into public.feed_events (group_id, kind, actor_id, subject_id, payload)
    values (
      v_fr.group_id, 'freeze_result', v_fr.requester_id, null,
      pg_catalog.jsonb_build_object(
        'freeze_request_id', v_fr.id,
        'outcome', v_status,
        'reason', v_fr.reason,
        'miss_removed', v_miss_removed,
        'approve_count', v_approve,
        'deny_count', v_deny,
        'commitment_id', v_commitment.id,
        'commitment_kind', v_commitment.kind,
        'schedule_type', v_commitment.schedule_type,
        'activity_name', v_activity,
        'task_name', v_commitment.name,
        'session_id', v_fr.session_id,
        'week_start', v_fr.week_start,
        'session_day', case
          when v_commitment.kind = 'task' then v_commitment.deadline
          when v_commitment.schedule_type = 'fixed_days'
            then v_session.week_start + (v_session.slot::integer - 1)
        end,
        'actor_name', (select p.display_name from public.profiles p where p.id = v_fr.requester_id),
        'left_names', v_left
      )
    );

    -- Story 6.6: the requester hears the outcome, unless nobody else could vote (approved at once).
    if private.freeze_others_at_open(v_fr.id) > 0 then
      select g.name into v_group_name from public.groups g where g.id = v_fr.group_id;
      perform private.queue_notification(
        v_fr.requester_id, v_fr.group_id, 'vote_results', 'freeze', v_fr.id, null, null, null,
        pg_catalog.jsonb_build_object(
          'group_name', v_group_name,
          'activity_name', case when v_commitment.kind = 'task'
                                then coalesce(v_commitment.name, v_activity)
                                else v_activity end,
          'outcome', v_status,
          'left_names', v_left
        ),
        'result:' || v_fr.id::text || ':' || v_fr.requester_id::text
      );
    end if;
    return;
  end if;

  if v_ch.closed_at is not null or v_ch.status = 'cancelled' then
    return;
  end if;

  select
    pg_catalog.count(*) filter (where v.choice = 'fake')::integer,
    pg_catalog.count(*) filter (where v.choice = 'real')::integer
  into v_fake, v_real
  from public.votes v
  where v.challenge_id = v_ch.id
    and (v.cast_at + interval '6 seconds' <= now() or now() >= v_ch.closes_at);

  v_ballots := v_fake + v_real;
  v_fake := 1 + v_fake;
  v_status := case when v_fake > v_real then 'fake' else 'real' end;

  v_variant := case
    when private.challenge_others_at_open(v_ch.id) = 0 then 'two_person'
    when v_ballots = 0 then 'lone'
    else 'normal'
  end;

  update public.challenges
  set status = v_status,
      fake_count = v_fake,
      real_count = v_real,
      closed_at = now()
  where id = v_ch.id;

  select c.* into v_checkin from public.checkins c where c.id = v_ch.checkin_id;
  select cm.* into v_commitment from public.commitments cm where cm.id = v_checkin.commitment_id;
  select coalesce(pa.name, ga.custom_name) into v_activity
  from public.group_activities ga
  left join public.preset_activities pa on pa.key = ga.preset_key
  where ga.id = v_commitment.group_activity_id;

  select coalesce(pg_catalog.jsonb_agg(d.display_name order by d.dropped_at, d.display_name),
                  '[]'::jsonb)
    into v_left
  from private.vote_dropped_ballots d
  where d.challenge_id = v_ch.id
    and d.display_name <> '';

  select p.display_name into v_owner_name from public.profiles p where p.id = v_ch.subject_user_id;

  insert into public.feed_events (group_id, kind, actor_id, subject_id, payload)
  values (
    v_ch.group_id, 'ruling', v_ch.challenger_id, v_ch.subject_user_id,
    pg_catalog.jsonb_build_object(
      'challenge_id', v_ch.id,
      'checkin_id', v_ch.checkin_id,
      'outcome', v_status,
      'fake_count', v_fake,
      'real_count', v_real,
      'variant', v_variant,
      'actor_name', (select p.display_name from public.profiles p where p.id = v_ch.challenger_id),
      'subject_name', v_owner_name,
      'commitment_id', v_commitment.id,
      'commitment_kind', v_commitment.kind,
      'activity_name', v_activity,
      'task_name', v_commitment.name,
      'left_names', v_left
    )
  );

  if v_status = 'fake' and v_checkin.session_id is not null then
    update public.sessions s
    set miss_recorded_at = now()
    where s.id = v_checkin.session_id
      and s.ends_at <= now()
      and s.miss_recorded_at is null
      and private.session_status(s) = 'missed';
  end if;

  -- Story 6.6: the owner hears the ruling; so does the challenger, unless they ruled it alone in a
  -- group of two. Counts as the Feed sticky shows them (doesn't count includes the challenger's).
  select g.name into v_group_name from public.groups g where g.id = v_ch.group_id;
  v_title := case when v_commitment.kind = 'task'
                  then coalesce(v_commitment.name, v_activity)
                  else v_activity end;

  perform private.queue_notification(
    x.user_id, v_ch.group_id, 'vote_results', 'checkin', v_ch.checkin_id, null, null, null,
    pg_catalog.jsonb_build_object(
      'group_name', v_group_name,
      'role', x.role,
      'owner_name', v_owner_name,
      'activity_name', v_title,
      'outcome', case when v_status = 'fake' then 'doesnt_count' else 'counts' end,
      'counts_votes', v_real,
      'doesnt_votes', v_fake,
      'left_names', v_left
    ),
    'result:' || v_ch.id::text || ':' || x.user_id::text
  )
  from (
    select v_ch.subject_user_id as user_id, 'owner'::text as role
    union all
    select v_ch.challenger_id, 'challenger'::text
    where v_variant <> 'two_person'
  ) x;
end;
$$;

revoke execute on function private.close_vote(uuid) from public, anon, authenticated;

-- 3. RPC: challenge a check-in (from 20261215000000_challenges.sql), the same body plus: with 3+
--    current members, one `votes_to_cast` row per eligible voter (current at opened_at, not the
--    owner, not the challenger). A group of two is ruled at once as before (close_vote queues the
--    owner's result). Same signature.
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

-- 4. RPC: request a freeze (from 20261219000000_freeze_requests.sql), the same body plus: with 2+
--    current members, one `votes_to_cast` row per eligible voter (every other current member) with
--    the day label ("Sat": a fixed day's session day or a task's deadline; null for times per
--    week). A solo request is approved at once as before and writes no row. Same signature.
create or replace function public.request_freeze(
  p_commitment_id uuid,
  p_reason text,
  p_session_id uuid default null,
  p_week_start date default null
)
returns table (freeze_request_id uuid, status text, closes_at timestamptz, session_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_c public.commitments;
  v_reason text;
  v_is_week boolean;
  v_session public.sessions;
  v_status text;
  v_week date;
  v_this date;
  v_tz text;
  v_lock_at timestamptz;
  v_last_stamp timestamptz;
  v_counts record;
  v_members integer;
  v_id uuid;
  v_params jsonb;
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

  v_reason := nullif(pg_catalog.regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g'), '');
  if v_reason is null or pg_catalog.char_length(v_reason) > 80 then
    raise exception 'reason_required';
  end if;

  v_is_week := v_c.kind = 'commitment' and v_c.schedule_type = 'times_per_week';

  if v_is_week then
    if p_week_start is null or p_session_id is not null then
      raise exception 'invalid_freeze';
    end if;
    v_week := p_week_start;
  else
    if p_session_id is null or p_week_start is not null then
      raise exception 'invalid_freeze';
    end if;
    select s.* into v_session
    from public.sessions s
    where s.id = p_session_id
      and s.commitment_id = v_c.id;
    if v_session.id is null then
      raise exception 'invalid_freeze';
    end if;
    v_week := v_session.week_start;
  end if;

  v_lock_at := private.week_lock_at(v_c.group_id, v_week);
  if v_now >= v_lock_at then
    raise exception 'week_locked';
  end if;

  v_tz := private.member_time_zone(v_uid, v_week);

  if not v_is_week then
    v_status := private.session_status(v_session);
    if v_status = 'done' then
      raise exception 'session_done';
    end if;
    if v_status = 'frozen' then
      raise exception 'session_frozen';
    end if;
    if exists (
      select 1 from public.freeze_requests f
      where f.session_id = v_session.id and f.status = 'pending'
    ) then
      raise exception 'freeze_pending';
    end if;
    if private.session_fake_ruling_miss(v_session) then
      raise exception 'fake_ruling_miss';
    end if;
    if not (
      v_now < v_session.ends_at
      or (v_session.miss_recorded_at is not null
          and v_now < private.next_local_midnight(v_session.miss_recorded_at, v_tz))
    ) then
      raise exception 'freeze_window_closed';
    end if;
  else
    select w.week_start into v_this from private.member_current_week(v_uid, v_now) w;
    if v_week = v_this then
      null;
    elsif v_week = v_this - 7 then
      select max(s.miss_recorded_at) into v_last_stamp
      from public.sessions s
      where s.commitment_id = v_c.id and s.week_start = v_week;
      if v_last_stamp is null or v_now >= private.next_local_midnight(v_last_stamp, v_tz) then
        raise exception 'freeze_window_closed';
      end if;
    else
      raise exception 'freeze_window_closed';
    end if;

    select x.* into v_counts from private.freeze_week_counts(v_c.id, v_week) x;
    if v_counts.rows_count = 0 then
      raise exception 'freeze_window_closed';
    end if;
    if v_counts.counted >= v_counts.rows_count - v_counts.approved - v_counts.pending then
      raise exception 'target_met';
    end if;

    select s.* into v_session
    from public.sessions s
    where s.commitment_id = v_c.id
      and s.week_start = v_week
      and private.session_status(s) not in ('done', 'frozen')
      and not exists (
        select 1 from public.freeze_requests f
        where f.session_id = s.id and f.status = 'pending'
      )
      and not private.session_fake_ruling_miss(s)
    order by s.slot desc
    limit 1;
    if v_session.id is null then
      raise exception 'target_met';
    end if;
  end if;

  begin
    insert into public.freeze_requests
      (group_id, requester_id, commitment_id, session_id, week_start, reason, opened_at, closes_at)
    values
      (v_c.group_id, v_uid, v_c.id, v_session.id, v_week, v_reason, v_now,
       least(v_now + interval '24 hours', v_lock_at))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'freeze_pending';
  end;

  select pg_catalog.count(*)::integer into v_members
  from public.memberships m
  where m.group_id = v_c.group_id
    and m.ended_at is null;

  if v_members = 1 then
    perform private.close_vote(v_id);
  else
    -- Story 6.6: every eligible voter gets one `votes_to_cast` row (never the reason).
    select pg_catalog.jsonb_build_object(
             'group_name', (select g.name from public.groups g where g.id = v_c.group_id),
             'requester_name', (select p.display_name from public.profiles p where p.id = v_uid),
             'activity_name',
               coalesce(case when v_c.kind = 'task' then v_c.name end, pa.name, ga.custom_name),
             'day_label', case
               when v_c.kind = 'task' then pg_catalog.to_char(v_c.deadline, 'Dy')
               when v_c.schedule_type = 'fixed_days'
                 then pg_catalog.to_char(v_session.week_start + (v_session.slot::integer - 1), 'Dy')
             end
           )
      into v_params
    from public.group_activities ga
    left join public.preset_activities pa on pa.key = ga.preset_key
    where ga.id = v_c.group_activity_id;

    perform private.queue_notification(
      m.user_id, v_c.group_id, 'votes_to_cast', 'freeze', v_id, null, null, null,
      v_params,
      'votes:freeze:' || v_id::text || ':' || m.user_id::text
    )
    from public.memberships m
    where m.group_id = v_c.group_id
      and m.ended_at is null
      and private.freeze_voter_eligible(v_id, m.user_id);
  end if;

  return query
  select f.id, f.status, f.closes_at, f.session_id
  from public.freeze_requests f
  where f.id = v_id;
end;
$$;

-- 5. End a membership (from 20261222000000_membership_votes_due.sql), the same body plus: step (2)
--    records each ballot it drops (private.vote_dropped_ballots, the leaver's name at the time)
--    before deleting it, so close_vote can say who left before the vote closed. Same signature.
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

revoke execute on function private.end_membership(uuid, text) from public, anon, authenticated;

-- 6. Lock one week (from 20261214000000_epic_4_retro.sql), the same body plus: when the week has
--    winners, one `weekly_winner` row (target the week) for every member current at lock_at (the
--    week's ranked rows, as Team Player), winner_count = the number of winners. Solo, unscored and
--    0-point weeks have no winners, so no rows. Same signature.
create or replace function private.lock_week(p_group_id uuid, p_week_start date)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_lock_at timestamptz;
  v_locked_at timestamptz;
  v_members integer;
  v_ranked boolean;
  v_winners uuid[] := '{}'::uuid[];
  v_top integer;
  v_goal_target smallint;
  v_goal_period text;
  v_goal_average numeric;
  v_goal_hit boolean;
  v_goal_result numeric;
  v_group_name text;
begin
  select gw.lock_at, gw.locked_at into v_lock_at, v_locked_at
  from public.group_weeks gw
  where gw.group_id = p_group_id
    and gw.week_start = p_week_start
  for update;

  if not found or v_locked_at is not null or v_lock_at > now() then
    return false;
  end if;

  perform c.id
  from public.commitments c
  where c.group_id = p_group_id
  for share;

  insert into public.week_results
    (group_id, membership_id, user_id, week_start, weekly_points, sessions_done,
     sessions_planned, sessions_frozen, rank)
  select p_group_id, r.membership_id, r.user_id, p_week_start, r.weekly_points, r.sessions_done,
         r.sessions_planned, r.sessions_frozen, r.rank
  from private.week_ranking(p_group_id, p_week_start, v_lock_at) r;
  get diagnostics v_members = row_count;
  v_ranked := v_members >= 2;

  -- streak_through_week reads stored rows of earlier weeks only: this statement's own rows are not
  -- visible to it.
  insert into public.week_commitment_results
    (group_id, commitment_id, membership_id, week_start, planned, done, frozen, target_met,
     streak_after)
  select c.group_id, c.id, c.membership_id, p_week_start, x.planned, x.done, x.frozen,
         x.planned - x.frozen > 0 and x.done >= x.planned - x.frozen,
         private.streak_through_week(c.id, p_week_start)
  from public.commitments c
  join public.week_results wr
    on wr.membership_id = c.membership_id
   and wr.week_start = p_week_start
  cross join lateral (
    select
      count(*)::integer as planned,
      (count(*) filter (where z.status = 'done'))::integer as done,
      (count(*) filter (where z.status = 'frozen'))::integer as frozen
    from public.sessions s
    cross join lateral (select private.session_status(s) as status) z
    where s.commitment_id = c.id
      and s.week_start = p_week_start
  ) x
  where c.group_id = p_group_id
    and x.planned > 0;

  if v_ranked then
    select coalesce(pg_catalog.array_agg(wr.user_id order by wr.user_id), '{}'::uuid[])
      into v_winners
    from public.week_results wr
    where wr.group_id = p_group_id
      and wr.week_start = p_week_start
      and wr.rank is not null
      and wr.weekly_points > 0
      and wr.weekly_points = (
        select max(w2.weekly_points)
        from public.week_results w2
        where w2.group_id = p_group_id
          and w2.week_start = p_week_start
          and w2.rank is not null
      );
  end if;

  -- The goal (Story 4.7; monthly rule decided by Aldrin 2026-11-21). goal_average: a ranked week
  -- with someone with a score. Weekly: decided on that average. Monthly: decided on the lock that
  -- closes the month (the next week's lock falls in another month) from goal_month_value, also
  -- when this week has no average; a month with no average anywhere has no result.
  select g.target_pct, g.period into v_goal_target, v_goal_period
  from private.goal_for_week(p_group_id, p_week_start) g;

  if v_goal_target is not null then
    if v_ranked then
      select pg_catalog.round(pg_catalog.avg(wr.weekly_points), 1) into v_goal_average
      from public.week_results wr
      where wr.group_id = p_group_id
        and wr.week_start = p_week_start
        and wr.weekly_points is not null;
    end if;

    if v_goal_period = 'weekly' then
      if v_goal_average is not null then
        v_goal_result := v_goal_average;
        v_goal_hit := v_goal_average >= v_goal_target;
      end if;
    elsif v_members > 0
          and private.lock_month(p_group_id, p_week_start + 7)
              <> private.lock_month(p_group_id, p_week_start) then
      v_goal_result := private.goal_month_value(p_group_id, p_week_start, v_goal_average);
      if v_goal_result is not null then
        v_goal_hit := v_goal_result >= v_goal_target;
      end if;
    end if;

    if v_goal_average is null and v_goal_hit is null then
      v_goal_target := null;
      v_goal_period := null;
    end if;
  end if;

  insert into public.group_week_results
    (group_id, week_start, scored, ranked, winner_user_ids, goal_target, goal_period, goal_average,
     goal_hit, goal_result_average)
  values (p_group_id, p_week_start, v_members > 0, v_ranked, v_winners, v_goal_target,
          v_goal_period, v_goal_average, v_goal_hit, v_goal_result);

  -- Story 4.5: the Weekly Winner badge for each winner (co-winners each earn it) and one feed event
  -- (1 ms after the lock time, so it sits above the goal sticky).
  if pg_catalog.cardinality(v_winners) > 0 then
    insert into public.badge_awards
      (group_id, membership_id, user_id, badge_key, week_start, awarded_at)
    select p_group_id, wr.membership_id, wr.user_id, 'weekly_winner', p_week_start, now()
    from public.week_results wr
    where wr.group_id = p_group_id
      and wr.week_start = p_week_start
      and wr.user_id = any (v_winners)
    on conflict (membership_id, badge_key, week_start) do nothing;

    select max(wr.weekly_points) into v_top
    from public.week_results wr
    where wr.group_id = p_group_id
      and wr.week_start = p_week_start
      and wr.user_id = any (v_winners);

    insert into public.feed_events (group_id, kind, created_at, payload)
    select p_group_id, 'weekly_winner', v_lock_at + interval '1 millisecond',
           pg_catalog.jsonb_build_object(
             'week_start', p_week_start,
             'weekly_points', v_top,
             'winner_user_ids', pg_catalog.to_jsonb(v_winners),
             'winners', coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('user_id', p.id, 'name', p.display_name)
               order by p.display_name, p.id
             ), '[]'::jsonb)
           )
    from public.profiles p
    where p.id = any (v_winners);

    -- Story 6.6: everyone current at lock_at hears the week has a winner (winners too).
    select g.name into v_group_name from public.groups g where g.id = p_group_id;
    perform private.queue_notification(
      wr.user_id, p_group_id, 'weekly_winner', 'week', null, p_week_start, null, null,
      pg_catalog.jsonb_build_object(
        'group_name', v_group_name,
        'winner_count', pg_catalog.cardinality(v_winners)
      ),
      'winner:' || p_group_id::text || ':' || p_week_start::text || ':' || wr.user_id::text
    )
    from public.week_results wr
    where wr.group_id = p_group_id
      and wr.week_start = p_week_start;
  end if;

  -- Story 4.7: one feed event per decided goal result (no member named), at the lock time.
  if v_goal_hit is not null then
    insert into public.feed_events (group_id, kind, created_at, payload)
    values (
      p_group_id, 'goal_result', v_lock_at,
      pg_catalog.jsonb_build_object(
        'week_start', p_week_start,
        'period', v_goal_period,
        'target', v_goal_target,
        'average', v_goal_result,
        'hit', v_goal_hit
      )
    );
  end if;

  -- Team Player on every hit (Aldrin 2026-11-21): every member current at lock_at, one award per
  -- deciding week.
  if v_goal_hit then
    insert into public.badge_awards
      (group_id, membership_id, user_id, badge_key, week_start, awarded_at)
    select p_group_id, wr.membership_id, wr.user_id, 'team_player', p_week_start, now()
    from public.week_results wr
    where wr.group_id = p_group_id
      and wr.week_start = p_week_start
    on conflict (membership_id, badge_key, week_start) do nothing;
  end if;

  -- Story 4.6: the criteria badges, each earned once per membership (after the winner awards, so a
  -- third win earns Dynasty at the same lock). Weekly Winner and Team Player repeat and are awarded
  -- above.
  insert into public.badge_awards
    (group_id, membership_id, user_id, badge_key, week_start, awarded_at)
  select p_group_id, wr.membership_id, wr.user_id, k.key, p_week_start, now()
  from public.week_results wr
  cross join lateral private.badge_criteria_met(wr.membership_id, p_week_start) as k(key)
  where wr.group_id = p_group_id
    and wr.week_start = p_week_start
    and k.key not in ('weekly_winner', 'team_player')
    and not exists (
      select 1 from public.badge_awards a
      where a.membership_id = wr.membership_id
        and a.badge_key = k.key
    )
  on conflict (membership_id, badge_key, week_start) do nothing;

  update public.group_weeks
  set locked_at = now()
  where group_id = p_group_id
    and week_start = p_week_start;

  return true;
end;
$$;

revoke execute on function private.lock_week(uuid, date) from public, anon, authenticated;
