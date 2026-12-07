-- Launch report (Story 7.6, NFR13, AD-16, AD-19): the database half of the launch check.
--
-- private.launch_report() returns one jsonb document that scripts/launch/launch-check.mjs reads
-- through the Management API query endpoint after each deploy (warn on dev, fail on prod), and that
-- Aldrin can run in the SQL editor for docs/launch-checklist.md. It reads catalogs and counts only:
-- no user ids, names, paths or secret values ever leave it (Vault is reported by name, as present
-- or not).
--
--   tables_without_rls  public tables (not extension-owned) with row level security off
--   anon_relations      public tables, views and sequences anon holds any privilege on (column
--                       grants included)
--   anon_functions      public functions (not extension-owned) anon may execute; the app grants
--                       none (every client RPC is authenticated-only), so any entry is a finding
--   buckets             every Storage bucket with its public flag (checkins and avatars expected)
--   vault               the four Vault names the tick needs, true when present
--   migrations          applied migration versions, or null where the history table is absent
--   storage             per bucket: objects, bytes, objects older than 7 days (the orphan scan's
--                       input, deferred-work 7.1 row 7)
--
-- Additive: one new private function, no client grants.

create or replace function private.launch_report()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_tables jsonb;
  v_relations jsonb;
  v_functions jsonb;
  v_buckets jsonb;
  v_vault jsonb;
  v_migrations jsonb;
  v_storage jsonb;
begin
  select coalesce(pg_catalog.jsonb_agg(c.relname::text order by c.relname::text), '[]'::jsonb)
  into v_tables
  from pg_catalog.pg_class c
  where c.relnamespace = 'public'::regnamespace
    and c.relkind in ('r', 'p')
    and not c.relrowsecurity
    and not exists (
      select 1 from pg_catalog.pg_depend d
      where d.classid = 'pg_catalog.pg_class'::regclass and d.objid = c.oid and d.deptype = 'e');

  select coalesce(pg_catalog.jsonb_agg(c.relname::text order by c.relname::text), '[]'::jsonb)
  into v_relations
  from pg_catalog.pg_class c
  where c.relnamespace = 'public'::regnamespace
    and (
      (c.relkind in ('r', 'p', 'v', 'm', 'f')
        and (pg_catalog.has_table_privilege('anon', c.oid,
               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
             or pg_catalog.has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')))
      or (c.relkind = 'S'
        and pg_catalog.has_sequence_privilege('anon', c.oid, 'USAGE, SELECT, UPDATE')))
    and not exists (
      select 1 from pg_catalog.pg_depend d
      where d.classid = 'pg_catalog.pg_class'::regclass and d.objid = c.oid and d.deptype = 'e');

  select coalesce(pg_catalog.jsonb_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text), '[]'::jsonb)
  into v_functions
  from pg_catalog.pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
    and not exists (
      select 1 from pg_catalog.pg_depend d
      where d.classid = 'pg_catalog.pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');

  select coalesce(
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', b.id, 'public', coalesce(b.public, false))
                                order by b.id),
           '[]'::jsonb)
  into v_buckets
  from storage.buckets b;

  select pg_catalog.jsonb_object_agg(n.name, exists (select 1 from vault.secrets s where s.name = n.name))
  into v_vault
  from (values ('push_send_secret'), ('push_send_url'), ('storage_cleanup_secret'), ('storage_cleanup_url')) n(name);

  -- The CLI's history table exists on hosted projects and the local stack, not on every test
  -- database: read it only when it is there.
  if pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null then
    execute 'select coalesce(pg_catalog.jsonb_agg(m.version::text order by m.version::text), ''[]''::jsonb)
             from supabase_migrations.schema_migrations m'
    into v_migrations;
  end if;

  select coalesce(pg_catalog.jsonb_object_agg(s.bucket_id, pg_catalog.jsonb_build_object(
           'objects', s.objects, 'bytes', s.bytes, 'objects_older_7d', s.older)), '{}'::jsonb)
  into v_storage
  from (
    select o.bucket_id,
           count(*)::bigint as objects,
           coalesce(sum(case when (o.metadata ->> 'size') ~ '^[0-9]+$'
                             then (o.metadata ->> 'size')::bigint end), 0)::bigint as bytes,
           count(*) filter (where o.created_at < pg_catalog.now() - interval '7 days')::bigint as older
    from storage.objects o
    group by o.bucket_id
  ) s;

  return pg_catalog.jsonb_build_object(
    'tables_without_rls', v_tables,
    'anon_relations', v_relations,
    'anon_functions', v_functions,
    'buckets', v_buckets,
    'vault', v_vault,
    'migrations', v_migrations,
    'storage', v_storage
  );
end;
$$;

-- Grants (AD-16): not a client RPC. The deploy job calls it as the project owner.
revoke execute on function private.launch_report() from public, anon, authenticated;
