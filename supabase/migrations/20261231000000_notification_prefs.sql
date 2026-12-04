-- Notification settings (Story 6.8, FR-32, FR-34, FR-35, AD-2, AD-3, AD-10, AD-14, AD-15, AD-16).
--
-- A member switches each notification type on or off in Me > Settings. One row per user per type
-- in `notification_prefs`, global across the member's groups and devices; a missing row means
-- enabled. The table is read by its owner and written only by set_notification_pref.
--
-- private.queue_notification (Story 6.2, the one producer path) now reads the recipient's pref:
--   nudge off            no row at all (no push, nothing in the bell list; Today still shows the
--                        due session);
--   any other type off   the row is written with push_wanted = false and push_status = null, so it
--                        shows in the bell list and push-send never claims or pings it (claim and
--                        ping already require push_wanted and a pending/sending status);
--   reminder             never affected (a reminder is controlled by adding or removing it).
-- A pref change does not touch rows already queued.
--
-- Additive only: one new table, one new RPC; queue_notification replaced in place with the same
-- signature, so every producer keeps calling it unchanged.

-- 1. Table
create table public.notification_prefs (
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null
    constraint notification_prefs_type_check
    check (type in ('nudge', 'votes_to_cast', 'vote_results', 'overtaken', 'weekly_winner')),
  enabled boolean not null,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint notification_prefs_pkey primary key (user_id, type)
);

create trigger notification_prefs_set_updated_at
  before update on public.notification_prefs
  for each row execute function private.set_updated_at();

-- 2. Row level security: the owner reads their rows; no client writes.
alter table public.notification_prefs enable row level security;

create policy notification_prefs_select_own
  on public.notification_prefs
  for select
  to authenticated
  using (user_id = (select auth.uid()));

revoke all on table public.notification_prefs from public, anon, authenticated;
grant select on table public.notification_prefs to authenticated;

-- 3. RPC: switch one type on or off for the caller (AD-14). Signed in (not_authenticated); a type
--    outside the five (also null, and `reminder`) raises invalid_type. Upserts the caller's row and
--    returns the saved value. A null p_enabled counts as on.
create or replace function public.set_notification_pref(p_type text, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_enabled boolean := coalesce(p_enabled, true);
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if p_type is null
     or p_type not in ('nudge', 'votes_to_cast', 'vote_results', 'overtaken', 'weekly_winner') then
    raise exception 'invalid_type';
  end if;

  insert into public.notification_prefs as np (user_id, type, enabled)
  values (v_uid, p_type, v_enabled)
  on conflict (user_id, type) do update
    set enabled = excluded.enabled
    where np.enabled is distinct from excluded.enabled;

  return v_enabled;
end;
$$;

revoke execute on function public.set_notification_pref(text, boolean) from public, anon, authenticated;
grant execute on function public.set_notification_pref(text, boolean) to authenticated;

-- 4. The one producer path, now reading prefs (see the header). Same signature and return: the id,
--    or null when nothing was written (a dedupe hit, or a nudge the recipient switched off).
create or replace function private.queue_notification(
  p_user_id uuid,
  p_group_id uuid,
  p_type text,
  p_target_kind text,
  p_target_id uuid,
  p_week_start date,
  p_session_id uuid,
  p_reminder_id uuid,
  p_params jsonb,
  p_dedupe_key text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_enabled boolean := true;
begin
  if p_type is distinct from 'reminder' then
    select np.enabled into v_enabled
    from public.notification_prefs np
    where np.user_id = p_user_id
      and np.type = p_type;
    v_enabled := coalesce(v_enabled, true);
  end if;

  if not v_enabled and p_type = 'nudge' then
    return null;
  end if;

  insert into public.notifications (
    user_id, group_id, type, target_kind, target_id, week_start, session_id, reminder_id,
    params, dedupe_key, push_wanted, push_status
  )
  values (
    p_user_id, p_group_id, p_type, p_target_kind, p_target_id, p_week_start, p_session_id,
    p_reminder_id, coalesce(p_params, '{}'::jsonb), p_dedupe_key, v_enabled,
    case when v_enabled then 'pending' end
  )
  on conflict (dedupe_key) do nothing
  returning id into v_id;

  return v_id;
end;
$$;

revoke execute on function private.queue_notification(uuid, uuid, text, text, uuid, date, uuid, uuid, jsonb, text)
  from public, anon, authenticated;
