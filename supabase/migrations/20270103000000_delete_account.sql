-- Delete my account (Story 7.2, FR-3, AD-2, AD-3, AD-5, AD-9, AD-12, AD-16, AD-18).
--
-- public.delete_account() (no parameters; the actor is auth.uid()) ends each current membership
-- through private.end_membership(.., 'account_deleted') (admin handover, last-member group delete
-- with its photos queued, cancelled votes, dropped ballots, early-close re-checks and the leave
-- feed event, exactly as for leaving), then deletes the caller's own rows in one transaction:
-- check-ins, ballots, notifications, prefs, push subscriptions, reminders, freeze requests,
-- commitments with their versions and sessions, feed events they acted in, and the profile.
-- Locked rows (week_results, week_commitment_results, badge_awards, group_week_results winners,
-- ended memberships) keep their numbers with the user reference set to null (AD-5). Photos,
-- avatars and the Auth user are queued in private.storage_deletions; storage-cleanup deletes the
-- objects through the Storage API and then the Auth user through the admin API.
--
-- Additive and backward compatible: new queue columns (defaults), a widened reason check, foreign
-- keys relaxed to nullable `on delete set null`, a new RPC, and in-place redefinitions with the
-- same signatures (save_profile, feed_events_append_only, get_board, get_winner_week);
-- claim_storage_deletions gains two result columns (dropped and re-created; private, called only
-- by storage-cleanup, which selects its columns by name). Routines call now() unqualified on
-- purpose (pgTAP re-points their search_path at test_overrides).

-- 1. The queue: what a row deletes (an object, or an Auth user) and whose account it belongs to.
alter table private.storage_deletions
  add column kind text not null default 'object'
    constraint storage_deletions_kind_check
    check (kind in ('object', 'auth_user')),
  add column user_id uuid null;

alter table private.storage_deletions drop constraint storage_deletions_reason_check;
alter table private.storage_deletions add constraint storage_deletions_reason_check
  check (reason in ('retention_1080', 'orphan', 'group_deleted', 'account_deleted'));

-- An auth_user row always names its user (and lives at bucket 'auth', path = the user id).
alter table private.storage_deletions add constraint storage_deletions_auth_user_check
  check (kind <> 'auth_user' or (user_id is not null and bucket = 'auth' and path = user_id::text));

create index storage_deletions_user_pending_idx
  on private.storage_deletions (user_id)
  where done_at is null and user_id is not null;

-- 2. References to profiles that must survive the profile delete: nullable, `on delete set null`.
--    memberships (AD-5: ended rows stay, anonymized), challenges.challenger_id (stored rulings
--    stay), overturns.admin_id, group_activities.created_by and group_goals.created_by (group
--    history stays). feed_events.actor_id is already nullable with `on delete set null`.
alter table public.memberships alter column user_id drop not null;
alter table public.memberships drop constraint memberships_user_id_fkey;
alter table public.memberships add constraint memberships_user_id_fkey
  foreign key (user_id) references public.profiles (id) on delete set null;
-- A current membership always has its member; only an ended one is ever anonymized.
alter table public.memberships add constraint memberships_current_has_user_check
  check (user_id is not null or ended_at is not null);

alter table public.challenges alter column challenger_id drop not null;
alter table public.challenges drop constraint challenges_challenger_id_fkey;
alter table public.challenges add constraint challenges_challenger_id_fkey
  foreign key (challenger_id) references public.profiles (id) on delete set null;

alter table public.overturns alter column admin_id drop not null;
alter table public.overturns drop constraint overturns_admin_id_fkey;
alter table public.overturns add constraint overturns_admin_id_fkey
  foreign key (admin_id) references public.profiles (id) on delete set null;

alter table public.group_activities alter column created_by drop not null;
alter table public.group_activities drop constraint group_activities_created_by_fkey;
alter table public.group_activities add constraint group_activities_created_by_fkey
  foreign key (created_by) references public.profiles (id) on delete set null;

alter table public.group_goals alter column created_by drop not null;
alter table public.group_goals drop constraint group_goals_created_by_fkey;
alter table public.group_goals add constraint group_goals_created_by_fkey
  foreign key (created_by) references public.profiles (id) on delete set null;

-- Locked per-habit rows outlive the habit (AD-5): deleting a commitment no longer cascades them.
alter table public.week_commitment_results alter column commitment_id drop not null;
alter table public.week_commitment_results drop constraint week_commitment_results_commitment_id_fkey;
alter table public.week_commitment_results add constraint week_commitment_results_commitment_id_fkey
  foreign key (commitment_id) references public.commitments (id) on delete set null;

-- 3. The feed's append-only guard (from 20261203000000_feed.sql) also lets delete_account through:
--    it sets the transaction-local flag proofy.account_deletion = 'on' around its own feed
--    changes. No client can set it (PostgREST exposes only public functions, and no client role
--    may update or delete feed_events anyway).
create or replace function private.feed_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_catalog.pg_trigger_depth() <= 1
    and coalesce(pg_catalog.current_setting('proofy.account_deletion', true), '') <> 'on' then
    raise exception 'feed_events_append_only';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- 4. Claim (from 20270102000000_storage_cleanup.sql), the same body plus: rows also return their
--    kind and user_id, and an auth_user row is claimed only once every object row of that user is
--    done (so the Auth user goes last; it retries with the same backoff). The result shape changes,
--    so the function is dropped and re-created.
drop function private.claim_storage_deletions(integer);

create function private.claim_storage_deletions(p_limit integer)
returns table (id uuid, bucket text, path text, attempts integer, kind text, user_id uuid)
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
      -- Story 7.2: an Auth user goes only after all of that user's objects are gone.
      and (
        d.kind <> 'auth_user'
        or not exists (
          select 1 from private.storage_deletions o
          where o.user_id = d.user_id
            and o.kind = 'object'
            and o.done_at is null)
      )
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
  returning d.id, d.bucket, d.path, d.attempts, d.kind, d.user_id;
$$;

-- 5. Delete my account. Serialized per account (the profile row lock): a second call waits, then
--    finds no profile and is a no-op that succeeds. A caller without a profile (never set up, or
--    already deleted) only gets its auth_user row queued (once).
create or replace function public.delete_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_membership record;
  v_ended text[] := '{}'::text[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  perform 1 from public.profiles p where p.id = v_uid for update;
  if not found then
    insert into private.storage_deletions (bucket, path, reason, kind, user_id)
    values ('auth', v_uid::text, 'account_deleted', 'auth_user', v_uid)
    on conflict (bucket, path) do nothing;
    return;
  end if;

  -- (1) Every current membership ends exactly as a leave does (AD-18).
  for v_membership in
    select m.id
    from public.memberships m
    where m.user_id = v_uid
      and m.ended_at is null
    order by m.joined_at, m.id
  loop
    perform private.end_membership(v_membership.id, 'account_deleted');
    v_ended := v_ended || v_membership.id::text;
  end loop;

  -- (2) Photos and avatars to the clean-up queue: both renditions of every check-in still there
  --     (a deleted group's were queued by end_membership), every object the user uploaded to
  --     `checkins` (held outbox uploads too) and everything under avatars/{uid}/. A path already
  --     queued and pending (e.g. group_deleted just now) keeps its reason and schedule but is
  --     tagged with the user, so the Auth user still waits for it; one already done is armed again
  --     (a re-delete of a gone object counts as done).
  insert into private.storage_deletions as sd (bucket, path, reason, kind, user_id)
  select q.bucket, q.path, 'account_deleted', 'object', v_uid
  from (
    select 'checkins'::text as bucket,
           c.group_id::text || '/' || c.id::text || '/' || r.rendition || '.webp' as path
    from public.checkins c
    cross join (values ('1080'), ('360')) r (rendition)
    where c.user_id = v_uid
    union
    select o.bucket_id, o.name
    from storage.objects o
    where o.bucket_id = 'checkins'
      and o.owner_id = v_uid::text
    union
    select o.bucket_id, o.name
    from storage.objects o
    where o.bucket_id = 'avatars'
      and pg_catalog.starts_with(o.name, v_uid::text || '/')
  ) q
  on conflict (bucket, path) do update
    set user_id = excluded.user_id,
        kind = excluded.kind,
        reason = case when sd.done_at is null then sd.reason else excluded.reason end,
        queued_at = case when sd.done_at is null then sd.queued_at else now() end,
        attempts = case when sd.done_at is null then sd.attempts else 0 end,
        last_error = case when sd.done_at is null then sd.last_error else null end,
        next_attempt_at = case when sd.done_at is null then sd.next_attempt_at else now() end,
        done_at = null
    where sd.done_at is not null or sd.user_id is null;

  -- (3) The Auth user goes after the objects (storage-cleanup checks that).
  insert into private.storage_deletions (bucket, path, reason, kind, user_id)
  values ('auth', v_uid::text, 'account_deleted', 'auth_user', v_uid)
  on conflict (bucket, path) do nothing;

  -- (4) The feed. The leave rows end_membership just wrote (member_left, and admin_handover when
  --     admin passed) stay, anonymized: "Deleted member left.". Every other row the user acted in
  --     goes (joins, misses, freeze results, rulings they opened, overturns they made, earlier
  --     leaves and removals), and so do rulings and overturns on their own check-ins. Rows that
  --     name them as the other person keep the row without the name; a winner sticky keeps its
  --     entry as an unnamed winner.
  perform pg_catalog.set_config('proofy.account_deletion', 'on', true);

  update public.feed_events e
  set actor_id = null,
      payload = e.payload || pg_catalog.jsonb_build_object('actor_name', null)
  where e.actor_id = v_uid
    and e.kind in ('member_left', 'admin_handover')
    and (e.payload ->> 'membership_id') = any (v_ended);

  delete from public.feed_events e
  where e.actor_id = v_uid
     or (e.subject_id = v_uid and e.kind in ('ruling', 'overturn'));

  update public.feed_events e
  set subject_id = null,
      payload = e.payload || pg_catalog.jsonb_build_object('subject_name', null)
  where e.subject_id = v_uid;

  update public.feed_events e
  set payload = e.payload || pg_catalog.jsonb_build_object(
        'winners', (
          select coalesce(pg_catalog.jsonb_agg(
                   case when w.value ->> 'user_id' = v_uid::text
                        then pg_catalog.jsonb_build_object('user_id', null, 'name', null)
                        else w.value end
                   order by w.ordinality), '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(coalesce(e.payload -> 'winners', '[]'::jsonb))
               with ordinality w (value, ordinality)),
        'winner_user_ids', (
          select coalesce(pg_catalog.jsonb_agg(
                   case when u.value = pg_catalog.to_jsonb(v_uid::text)
                        then 'null'::jsonb
                        else u.value end
                   order by u.ordinality), '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(e.payload -> 'winner_user_ids')
               with ordinality u (value, ordinality)))
  where e.kind = 'weekly_winner'
    and pg_catalog.jsonb_typeof(e.payload -> 'winner_user_ids') = 'array'
    and e.payload -> 'winner_user_ids' ? v_uid::text;

  perform pg_catalog.set_config('proofy.account_deletion', '', true);

  -- (5) Locked winners: the id becomes null in place, so the count of co-winners is unchanged.
  update public.group_week_results gr
  set winner_user_ids = pg_catalog.array_replace(gr.winner_user_ids, v_uid, null)
  where v_uid = any (gr.winner_user_ids);

  -- (6) The user's own rows. Ballots on closed votes go too (rulings keep their stored counts).
  delete from public.votes v where v.voter_id = v_uid;
  delete from public.freeze_requests f where f.requester_id = v_uid;
  delete from public.checkins c where c.user_id = v_uid;
  delete from public.reminders r
  using public.memberships m
  where r.membership_id = m.id
    and m.user_id = v_uid;
  -- Versions, sessions, any remaining check-ins, freeze requests and reminders cascade;
  -- week_commitment_results keep their numbers with commitment_id null.
  delete from public.commitments c where c.user_id = v_uid;
  delete from public.sessions s where s.user_id = v_uid;
  delete from public.notifications n where n.user_id = v_uid;
  delete from public.notification_prefs n where n.user_id = v_uid;
  delete from public.push_subscriptions s where s.user_id = v_uid;

  -- (7) The profile. `on delete set null` anonymizes memberships, challenges they opened,
  --     overturns, week_results, badge_awards, group activities and goals, groups and invites.
  delete from public.profiles p where p.id = v_uid;
end;
$$;

-- 6. Profile setup (from 20261117000000_profiles.sql), the same body plus: account_deleting while
--    the caller's account deletion is queued (its Auth user is not gone yet). Same signature.
create or replace function public.save_profile(p_display_name text, p_time_zone text)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := pg_catalog.regexp_replace(coalesce(p_display_name, ''), '^\s+|\s+$', '', 'g');
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  -- Story 7.2: a deleted account whose Auth user is not gone yet gets no new profile.
  if exists (
    select 1 from private.storage_deletions d
    where d.kind = 'auth_user' and d.user_id = v_uid
  ) then
    raise exception 'account_deleting';
  end if;

  if pg_catalog.char_length(v_name) not between 1 and 24 then
    raise exception 'invalid_display_name';
  end if;

  if p_time_zone is null
    or not exists (select 1 from pg_catalog.pg_timezone_names tz where tz.name = p_time_zone) then
    raise exception 'invalid_time_zone';
  end if;

  insert into public.profiles (id, display_name, time_zone)
  values (v_uid, v_name, p_time_zone)
  on conflict (id) do update
    set display_name = excluded.display_name
  returning * into v_profile;

  return v_profile;
end;
$$;

-- 7. The Board (from 20261210000000_weekly_winner.sql), the same body plus: a locked week keeps
--    its anonymized rows (user_id null, no name, "Deleted member" in the app); is_winner is never
--    null, and an anonymized rank-1 row is a winner when winner_user_ids holds a null. Same
--    signature and result.
create or replace function public.get_board(p_group_id uuid, p_week_start date)
returns table (
  user_id uuid,
  display_name text,
  avatar_path text,
  weekly_points integer,
  sessions_done integer,
  sessions_planned integer,
  sessions_frozen integer,
  rank integer,
  waiting boolean,
  miss_count integer,
  best_streak integer,
  plan jsonb,
  task_count integer,
  lock_at timestamptz,
  is_current_week boolean,
  time_zone text,
  locked boolean,
  is_winner boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_locked boolean;
  v_waiting boolean;
  v_current date;
  v_lock_at timestamptz;
  v_tz text;
  v_winners uuid[] := '{}'::uuid[];
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if not private.is_member(p_group_id) then
    raise exception 'not_member';
  end if;

  v_locked := coalesce((
    select gw.locked_at is not null
    from public.group_weeks gw
    where gw.group_id = p_group_id and gw.week_start = p_week_start
  ), false);

  if v_locked then
    select not gr.ranked, gr.winner_user_ids into v_waiting, v_winners
    from public.group_week_results gr
    where gr.group_id = p_group_id and gr.week_start = p_week_start;
    v_waiting := coalesce(v_waiting, true);
    v_winners := coalesce(v_winners, '{}'::uuid[]);
  else
    select count(*) < 2 into v_waiting
    from public.memberships m
    where m.group_id = p_group_id
      and m.ended_at is null;
  end if;

  v_current := private.group_current_week(p_group_id, now());
  v_tz := private.group_time_zone(p_group_id, p_week_start);
  v_lock_at := private.week_lock_at(p_group_id, p_week_start);

  return query
  with r as (
    select
      wr.membership_id,
      wr.user_id,
      wr.weekly_points,
      wr.sessions_done,
      wr.sessions_planned,
      wr.sessions_frozen,
      wr.rank,
      greatest(wr.sessions_planned - wr.sessions_done - wr.sessions_frozen, 0) as stored_misses
    from public.week_results wr
    where v_locked
      and wr.group_id = p_group_id
      and wr.week_start = p_week_start
    union all
    select
      w.membership_id,
      w.user_id,
      w.weekly_points,
      w.sessions_done,
      w.sessions_planned,
      w.sessions_frozen,
      w.rank,
      null::integer
    from private.week_ranking(p_group_id, p_week_start, null) w
    where not v_locked
  )
  select
    r.user_id,
    p.display_name,
    p.avatar_path,
    r.weekly_points,
    r.sessions_done,
    r.sessions_planned,
    r.sessions_frozen,
    r.rank,
    v_waiting,
    coalesce(r.stored_misses, (
      select count(*)::integer
      from public.sessions s
      where s.membership_id = r.membership_id
        and s.week_start = p_week_start
        and private.session_status(s) = 'missed'
    ), 0),
    coalesce((
      select max(private.current_streak(c.id))
      from public.commitments c
      where c.membership_id = r.membership_id
        and c.kind = 'commitment'
        and private.commitment_is_active(c)
    ), 0),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'activity_name', coalesce(pa.name, ga.custom_name),
          'schedule_type', c.schedule_type,
          'days', v.days,
          'target', v.target
        )
        order by c.created_at, c.id
      )
      from public.commitments c
      join public.group_activities ga on ga.id = c.group_activity_id
      left join public.preset_activities pa on pa.key = ga.preset_key
      left join lateral (
        select cv.days, cv.target
        from public.commitment_versions cv
        where cv.commitment_id = c.id
          and cv.effective_week_start <= p_week_start
        order by cv.effective_week_start desc
        limit 1
      ) v on true
      where c.membership_id = r.membership_id
        and c.kind = 'commitment'
        and exists (
          select 1 from public.sessions s
          where s.commitment_id = c.id and s.week_start = p_week_start
        )
    ), '[]'::jsonb),
    (
      select count(*)::integer
      from public.commitments c
      where c.membership_id = r.membership_id
        and c.kind = 'task'
        and exists (
          select 1 from public.sessions s
          where s.commitment_id = c.id and s.week_start = p_week_start
        )
    ),
    v_lock_at,
    p_week_start = v_current,
    v_tz,
    v_locked,
    case
      when r.user_id is null then
        r.rank = 1 and pg_catalog.array_position(v_winners, null) is not null
      else coalesce(r.user_id = any (v_winners), false)
    end
  from r
  left join public.profiles p on p.id = r.user_id
  order by r.rank nulls last, p.display_name nulls last, r.user_id nulls last, r.membership_id;
end;
$$;


-- 8. The winner card (from 20261211000000_badges_titles.sql), with the same two changes as the
--    Board. Same signature and result.
create or replace function public.get_winner_week(p_group_id uuid, p_week_start date)
returns table (
  week_start date,
  lock_at timestamptz,
  scored boolean,
  ranked boolean,
  winner_user_ids uuid[],
  user_id uuid,
  display_name text,
  avatar_path text,
  weekly_points integer,
  rank integer,
  is_winner boolean,
  badge_name text,
  badge_line text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_week date;
  v_name text;
  v_line text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if not private.is_member(p_group_id) then
    raise exception 'not_member';
  end if;

  if p_week_start is null then
    select max(gw.week_start) into v_week
    from public.group_weeks gw
    where gw.group_id = p_group_id
      and gw.locked_at is not null;
  else
    v_week := p_week_start;
  end if;

  select b.name, b.line into v_name, v_line
  from public.badges b
  where b.key = 'weekly_winner';

  return query
  select
    gr.week_start,
    gw.lock_at,
    gr.scored,
    gr.ranked,
    gr.winner_user_ids,
    m.user_id,
    m.display_name,
    m.avatar_path,
    m.weekly_points,
    m.rank,
    m.is_winner,
    v_name,
    v_line
  from public.group_week_results gr
  join public.group_weeks gw
    on gw.group_id = gr.group_id
   and gw.week_start = gr.week_start
   and gw.locked_at is not null
  left join lateral (
    select
      wr.user_id,
      p.display_name,
      p.avatar_path,
      wr.weekly_points,
      wr.rank,
      case
        when wr.user_id is null then
          wr.rank = 1 and pg_catalog.array_position(gr.winner_user_ids, null) is not null
        else coalesce(wr.user_id = any (gr.winner_user_ids), false)
      end as is_winner
    from public.week_results wr
    left join public.profiles p on p.id = wr.user_id
    where wr.group_id = gr.group_id
      and wr.week_start = gr.week_start
      and wr.rank is not null
      and (wr.rank <= 3 or coalesce(wr.user_id = any (gr.winner_user_ids), false))
  ) m on true
  where gr.group_id = p_group_id
    and gr.week_start = v_week
  order by m.is_winner desc nulls last,
           case when m.is_winner then null else m.rank end nulls first,
           m.display_name nulls last, m.user_id nulls last;
end;
$$;


-- 9. Grants (AD-16).
revoke execute on function private.claim_storage_deletions(integer) from public, anon, authenticated;
revoke execute on function private.feed_events_append_only() from public, anon, authenticated;
revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
revoke execute on function public.save_profile(text, text) from public, anon;
grant execute on function public.save_profile(text, text) to authenticated;
revoke execute on function public.get_board(uuid, date) from public, anon;
grant execute on function public.get_board(uuid, date) to authenticated;
revoke execute on function public.get_winner_week(uuid, date) from public, anon;
grant execute on function public.get_winner_week(uuid, date) to authenticated;
