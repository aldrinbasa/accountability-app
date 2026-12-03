-- Push subscriptions (Story 6.1, FR-35, AD-3, AD-16).
--
-- One row per browser push subscription (one endpoint per device and browser). The client
-- subscribes through the PushPort and saves the subscription here; push-send (Story 6.3) reads
-- the rows with the service role. This is the one direct client write besides profile fields:
-- a member may read, insert, update and delete only their own rows. Clients may write only
-- endpoint, p256dh, auth and user_agent (column grants); user_id comes from auth.uid() and the
-- database stamps last_seen_at and updated_at itself. The endpoint is unique, so a member's
-- upsert onto an endpoint another user owns is refused (RLS hides that row, 42501) and a plain
-- insert of it raises 23505.

-- 1. Table
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null
    constraint push_subscriptions_endpoint_key unique
    constraint push_subscriptions_endpoint_check
    check (pg_catalog.left(endpoint, 8) = 'https://' and pg_catalog.char_length(endpoint) <= 2048),
  p256dh text not null
    constraint push_subscriptions_p256dh_check
    check (pg_catalog.char_length(p256dh) between 1 and 256),
  auth text not null
    constraint push_subscriptions_auth_check
    check (pg_catalog.char_length(auth) between 1 and 256),
  user_agent text null
    constraint push_subscriptions_user_agent_check
    check (pg_catalog.char_length(user_agent) <= 512),
  last_seen_at timestamptz not null default pg_catalog.now(),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create index push_subscriptions_user_id_idx on public.push_subscriptions (user_id);

-- 2. Triggers: updated_at on every update (shared function) and last_seen_at on every insert
--    or update, so a client's save (insert, upsert or update) always marks the device as seen.
create or replace function private.push_subscription_seen()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.last_seen_at := pg_catalog.now();
  return new;
end;
$$;

-- Trigger functions are not checked for EXECUTE when they fire; no client role may call it.
revoke execute on function private.push_subscription_seen() from public, anon, authenticated;

create trigger push_subscriptions_set_updated_at
  before update on public.push_subscriptions
  for each row execute function private.set_updated_at();

create trigger push_subscriptions_seen
  before insert or update on public.push_subscriptions
  for each row execute function private.push_subscription_seen();

-- 3. Row level security: own rows only
alter table public.push_subscriptions enable row level security;

create policy push_subscriptions_select_own
  on public.push_subscriptions
  for select
  to authenticated
  using (user_id = (select auth.uid()));

create policy push_subscriptions_insert_own
  on public.push_subscriptions
  for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy push_subscriptions_update_own
  on public.push_subscriptions
  for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy push_subscriptions_delete_own
  on public.push_subscriptions
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- 4. Grants (the baseline revoked all defaults). Nothing for anon.
revoke all on table public.push_subscriptions from public, anon, authenticated;
grant select, delete on table public.push_subscriptions to authenticated;
grant insert (endpoint, p256dh, auth, user_agent) on table public.push_subscriptions to authenticated;
grant update (endpoint, p256dh, auth, user_agent) on table public.push_subscriptions to authenticated;
