-- Success-metric tracking and the 8-week survey (Story 7.5, NFR14, NFR15, AD-3, AD-5, AD-7, AD-16).
--
-- The week lock (tick step 5, private.lock_week) writes one counts-only row per group week into
-- private.group_week_metrics, in the lock's transaction and before tick step 7 prunes old
-- notifications (SM-4 reads the nudge rows). Rows hold no user ids, names, captions, reasons or
-- paths, and group_id has no foreign key, so they outlive account and group deletion. Two private
-- views turn the rows and the survey answers into PRD §8's numbers for Aldrin (psql / SQL editor).
-- public.survey_responses holds the SM-3 answer (owner-only reads, written only by answer_survey);
-- its user_id cascades from the profile, so delete_account (Story 7.2), which deletes the profile,
-- removes the answer in the same transaction.
--
-- Additive and backward compatible: a new private table, function and two views, lock_week
-- redefined in place (same signature, same body, one added call), a backfill of the weeks already
-- locked, and a new public table with two RPCs. Routines call now() unqualified on purpose (pgTAP
-- re-points their search_path at test_overrides).

-- 1. The weekly snapshot. One row per (group, week); counts only.
create table private.group_week_metrics (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  -- No foreign key: the row stays when the group is deleted.
  group_id uuid not null,
  week_start date not null
    constraint group_week_metrics_week_start_monday_check
    check (extract(isodow from week_start) = 1),
  -- As group_week_results: someone was current at lock_at / two or more were.
  scored boolean not null,
  ranked boolean not null,
  -- Members current at lock_at (the week's week_results rows), those with a score, those at 100%.
  members_current integer not null,
  members_scored integer not null,
  members_at_100 integer not null,
  -- Distinct authors of a check-in in the week that was not ruled out (extras too).
  active_checkers integer not null,
  -- Sessions of the members current at lock_at: planned (all), frozen, missed.
  planned_sessions integer not null,
  frozen_sessions integer not null,
  -- Check-ins of the week (members who left included): every row, sessions completed (one per
  -- session, ruled-out ones left out), extras (no session), late ones.
  checkins_total integer not null,
  checkins_counted integer not null,
  checkins_extra integer not null,
  checkins_late integer not null,
  misses integer not null,
  -- Challenges on the week's check-ins (any status), their rulings, and overturned rulings.
  challenges_opened integer not null,
  rulings_fake integer not null,
  rulings_real integer not null,
  overturns integer not null,
  -- Freeze requests for the week (any status), approved, denied.
  freezes_requested integer not null,
  freezes_approved integer not null,
  freezes_denied integer not null,
  -- SM-4: sessions of the week that got a 19:00 nudge, and those whose habit got a counted
  -- check-in on the nudge's member-local day.
  nudged_sessions integer not null,
  nudged_sessions_done integer not null,
  created_at timestamptz not null default pg_catalog.now(),
  constraint group_week_metrics_group_week_key unique (group_id, week_start),
  constraint group_week_metrics_counts_check check (
    members_current >= 0 and members_scored >= 0 and members_at_100 >= 0 and active_checkers >= 0
    and planned_sessions >= 0 and frozen_sessions >= 0 and checkins_total >= 0
    and checkins_counted >= 0 and checkins_extra >= 0 and checkins_late >= 0 and misses >= 0
    and challenges_opened >= 0 and rulings_fake >= 0 and rulings_real >= 0 and overturns >= 0
    and freezes_requested >= 0 and freezes_approved >= 0 and freezes_denied >= 0
    and nudged_sessions >= 0 and nudged_sessions_done >= 0
  )
);

alter table private.group_week_metrics enable row level security;
revoke all on table private.group_week_metrics from public, anon, authenticated;

-- 2. Write the metrics row of one locked group week. p_lock_at is the week's lock time (members
--    current then are the week_results rows). Writes nothing when the row exists. Reads only; no
--    user id leaves this function.
create or replace function private.write_group_week_metrics(
  p_group_id uuid,
  p_week_start date,
  p_lock_at timestamptz
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into private.group_week_metrics
    (group_id, week_start, scored, ranked, members_current, members_scored, members_at_100,
     active_checkers, planned_sessions, frozen_sessions, checkins_total, checkins_counted,
     checkins_extra, checkins_late, misses, challenges_opened, rulings_fake, rulings_real,
     overturns, freezes_requested, freezes_approved, freezes_denied, nudged_sessions,
     nudged_sessions_done)
  with members as (
    select
      (pg_catalog.count(*))::integer as current_n,
      (pg_catalog.count(*) filter (where wr.weekly_points is not null))::integer as scored_n,
      (pg_catalog.count(*) filter (where wr.weekly_points = 100))::integer as at_100,
      (coalesce(pg_catalog.sum(wr.sessions_planned), 0))::integer as planned,
      (coalesce(pg_catalog.sum(wr.sessions_frozen), 0))::integer as frozen,
      (coalesce(pg_catalog.sum(wr.sessions_planned - wr.sessions_done - wr.sessions_frozen), 0))::integer
        as missed
    from public.week_results wr
    where wr.group_id = p_group_id
      and wr.week_start = p_week_start
  ),
  -- The week's check-ins: on a session of week D, or extras counted inside the author's week D.
  week_checkins as (
    select c.id, c.user_id, c.session_id, c.is_late, private.checkin_removed(c.id) as removed
    from public.checkins c
    left join public.sessions s on s.id = c.session_id
    where c.group_id = p_group_id
      and (
        s.week_start = p_week_start
        or (
          s.id is null
          and c.counted_at >= private.local_start(
                p_week_start, private.member_time_zone(c.user_id, p_week_start))
          and c.counted_at < private.local_start(
                p_week_start + 7, private.member_time_zone(c.user_id, p_week_start))
        )
      )
  ),
  checkin_counts as (
    select
      (pg_catalog.count(*))::integer as total,
      (pg_catalog.count(distinct wc.session_id) filter (where not wc.removed))::integer as counted,
      (pg_catalog.count(*) filter (where wc.session_id is null))::integer as extra,
      (pg_catalog.count(*) filter (where wc.is_late))::integer as late,
      (pg_catalog.count(distinct wc.user_id) filter (where not wc.removed))::integer as checkers
    from week_checkins wc
  ),
  challenge_counts as (
    select
      (pg_catalog.count(*))::integer as opened,
      (pg_catalog.count(*) filter (where ch.status = 'fake'))::integer as fake,
      (pg_catalog.count(*) filter (where ch.status = 'real'))::integer as real_n,
      (pg_catalog.count(o.id))::integer as overturned
    from public.challenges ch
    join week_checkins wc on wc.id = ch.checkin_id
    left join public.overturns o on o.challenge_id = ch.id
  ),
  freeze_counts as (
    select
      (pg_catalog.count(*))::integer as requested,
      (pg_catalog.count(*) filter (where f.status = 'approved'))::integer as approved,
      (pg_catalog.count(*) filter (where f.status = 'denied'))::integer as denied
    from public.freeze_requests f
    where f.group_id = p_group_id
      and f.week_start = p_week_start
  ),
  -- SM-4: one entry per nudged session (its earliest nudge), done when the session's habit got a
  -- counted (session, not ruled out) check-in on that nudge's member-local day.
  nudged as (
    select distinct on (n.session_id)
      n.session_id, s.commitment_id,
      (n.created_at at time zone private.member_time_zone(n.user_id, s.week_start))::date as local_day,
      private.member_time_zone(n.user_id, s.week_start) as tz
    from public.notifications n
    join public.sessions s on s.id = n.session_id
    where n.type = 'nudge'
      and n.group_id = p_group_id
      and s.week_start = p_week_start
    order by n.session_id, n.created_at, n.id
  ),
  nudge_counts as (
    select
      (pg_catalog.count(*))::integer as nudged_n,
      (pg_catalog.count(*) filter (where exists (
        select 1
        from public.checkins c
        where c.commitment_id = nd.commitment_id
          and c.session_id is not null
          and (c.counted_at at time zone nd.tz)::date = nd.local_day
          and not private.checkin_removed(c.id)
      )))::integer as done_n
    from nudged nd
  )
  select p_group_id, p_week_start, m.current_n > 0, m.current_n >= 2, m.current_n, m.scored_n,
         m.at_100, cc.checkers, m.planned, m.frozen, cc.total, cc.counted, cc.extra, cc.late,
         m.missed, ch.opened, ch.fake, ch.real_n, ch.overturned, fr.requested, fr.approved,
         fr.denied, nc.nudged_n, nc.done_n
  from members m, checkin_counts cc, challenge_counts ch, freeze_counts fr, nudge_counts nc
  on conflict (group_id, week_start) do nothing;
end;
$$;

revoke execute on function private.write_group_week_metrics(uuid, date, timestamptz)
  from public, anon, authenticated;

-- 3. Lock one week (from 20261229000000_vote_notifications.sql), the same body plus: the group's
--    metrics row for the week, written just before locked_at is set, in its own sub-block so an
--    error there raises a WARNING and never blocks the lock. Same signature.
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

  -- Story 7.5: the counts-only metrics row of this group week (before step 7 prunes the nudges).
  -- A failure here only warns: the lock and its results still land.
  begin
    perform private.write_group_week_metrics(p_group_id, p_week_start, v_lock_at);
  exception when others then
    raise warning 'group_week_metrics % %: %', p_group_id, p_week_start, sqlerrm;
  end;

  update public.group_weeks
  set locked_at = now()
  where group_id = p_group_id
    and week_start = p_week_start;

  return true;
end;
$$;

revoke execute on function private.lock_week(uuid, date) from public, anon, authenticated;

-- 4. Backfill: every group week locked before this migration gets its row from what is still
--    there (week_results are frozen; event counts lose deleted accounts' rows and nudges already
--    pruned). Existing rows are kept.
select private.write_group_week_metrics(gw.group_id, gw.week_start, gw.lock_at)
from public.group_weeks gw
where gw.locked_at is not null
order by gw.week_start, gw.group_id;

-- 5. PRD §8 per group per week. Rates are null when their base is 0.
create view private.metrics_weekly as
select
  m.group_id,
  m.week_start,
  m.scored,
  m.ranked,
  m.members_current,
  m.members_scored,
  -- SM-1: members checking in.
  m.active_checkers as sm1_active_checkers,
  -- SM-2: share of scored members at 100%.
  m.members_at_100 as sm2_members_at_100,
  pg_catalog.round(m.members_at_100::numeric / nullif(m.members_scored, 0), 3) as sm2_share_at_100,
  -- SM-4: nudged sessions checked in the same day.
  m.nudged_sessions as sm4_nudged_sessions,
  m.nudged_sessions_done as sm4_nudged_sessions_done,
  pg_catalog.round(m.nudged_sessions_done::numeric / nullif(m.nudged_sessions, 0), 3)
    as sm4_nudge_rate,
  -- SM-C1: challenges per check-in, flagged over 5%.
  m.challenges_opened as smc1_challenges,
  pg_catalog.round(m.challenges_opened::numeric / nullif(m.checkins_total, 0), 3)
    as smc1_challenge_rate,
  coalesce(m.challenges_opened::numeric / nullif(m.checkins_total, 0) > 0.05, false)
    as smc1_over_5pct,
  m.rulings_fake,
  m.rulings_real,
  m.overturns,
  -- SM-C2: freezes per member current at the lock, and the share of decided freezes denied.
  m.freezes_requested as smc2_freezes_requested,
  m.freezes_approved as smc2_freezes_approved,
  m.freezes_denied as smc2_freezes_denied,
  pg_catalog.round(m.freezes_requested::numeric / nullif(m.members_current, 0), 2)
    as smc2_freezes_per_member,
  pg_catalog.round(m.freezes_denied::numeric / nullif(m.freezes_approved + m.freezes_denied, 0), 3)
    as smc2_denial_rate,
  -- SM-C3: planned sessions per scored member.
  m.planned_sessions as smc3_planned_sessions,
  m.frozen_sessions,
  m.misses,
  pg_catalog.round(m.planned_sessions::numeric / nullif(m.members_scored, 0), 2)
    as smc3_planned_per_scored_member,
  -- SM-C4: check-in volume.
  m.checkins_total as smc4_checkins_total,
  m.checkins_counted as smc4_checkins_counted,
  m.checkins_extra as smc4_checkins_extra,
  m.checkins_late,
  m.created_at
from private.group_week_metrics m;

-- 6. The SM-3 survey (one row per survey response).
create table public.survey_responses (
  -- One answer per person, ever. Goes with the profile (account deletion).
  user_id uuid primary key references public.profiles (id) on delete cascade,
  answer text not null
    constraint survey_responses_answer_check
    check (answer in ('more', 'same', 'less', 'dismissed')),
  answered_at timestamptz not null default pg_catalog.now()
);

-- Owner-only reads (AD-3); no client writes (answer_survey is the only writer).
alter table public.survey_responses enable row level security;

create policy survey_responses_select_own
  on public.survey_responses
  for select
  to authenticated
  using (user_id = (select auth.uid()));

revoke all on table public.survey_responses from public, anon, authenticated;
grant select on table public.survey_responses to authenticated;

-- 7. SM-3 summary: answers by option, people due (a profile whose earliest membership, current or
--    ended, started 56 days or more ago), and the response rate (real answers per person due).
create view private.metrics_survey as
with due as (
  select (pg_catalog.count(*))::integer as n
  from (
    select m.user_id
    from public.memberships m
    join public.profiles p on p.id = m.user_id
    group by m.user_id
    having min(m.joined_at) <= pg_catalog.now() - interval '56 days'
  ) d
),
answers as (
  select
    (pg_catalog.count(*) filter (where r.answer = 'more'))::integer as more_often,
    (pg_catalog.count(*) filter (where r.answer = 'same'))::integer as about_the_same,
    (pg_catalog.count(*) filter (where r.answer = 'less'))::integer as less_often,
    (pg_catalog.count(*) filter (where r.answer = 'dismissed'))::integer as dismissed,
    (pg_catalog.count(*) filter (where r.answer <> 'dismissed'))::integer as answered
  from public.survey_responses r
)
select
  a.more_often,
  a.about_the_same,
  a.less_often,
  a.dismissed,
  a.answered,
  d.n as members_due,
  pg_catalog.round(a.answered::numeric / nullif(d.n, 0), 3) as response_rate,
  -- SM-3 target: a majority of real answers say "More often".
  pg_catalog.round(a.more_often::numeric / nullif(a.answered, 0), 3) as share_more_often
from answers a, due d;

revoke all on table private.metrics_weekly from public, anon, authenticated;
revoke all on table private.metrics_survey from public, anon, authenticated;

-- 8. Is the caller's survey due? Their earliest membership (any group, current or ended) started
--    56 days or more ago and they have no response row.
create or replace function public.survey_status()
returns table (due boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select min(m.joined_at) <= now() - interval '56 days'
     from public.memberships m
     where m.user_id = auth.uid()),
    false
  ) and not exists (
    select 1 from public.survey_responses r where r.user_id = auth.uid()
  );
$$;

-- 9. Store the caller's answer once. A later call returns the stored row unchanged.
create or replace function public.answer_survey(p_answer text)
returns public.survey_responses
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.survey_responses;
begin
  if p_answer is null or p_answer not in ('more', 'same', 'less', 'dismissed') then
    raise exception 'invalid_answer';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'profile_required';
  end if;

  insert into public.survey_responses (user_id, answer, answered_at)
  values (v_uid, p_answer, now())
  on conflict (user_id) do nothing;

  select r.* into v_row from public.survey_responses r where r.user_id = v_uid;
  return v_row;
end;
$$;

revoke execute on function public.survey_status() from public, anon;
grant execute on function public.survey_status() to authenticated;
revoke execute on function public.answer_survey(text) from public, anon;
grant execute on function public.answer_survey(text) to authenticated;
