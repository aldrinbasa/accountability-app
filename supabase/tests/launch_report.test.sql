-- Launch report (Story 7.6): private.launch_report() on the migrated schema finds no public table
-- without RLS, nothing anon can read or execute in public, and both buckets private; probes planted
-- inside this transaction show up by name; it is closed to client roles.
--
-- Reads catalogs only, and asserts on its own probes by name, so it also passes against a restored
-- copy of real data (daily-ops restore check). Storage counts are shape-checked, never compared.
begin;
select plan(16);

select ok(
  not exists (
    select 1 from (values ('authenticated'), ('anon'), ('public')) r(role)
    where has_function_privilege(r.role, 'private.launch_report()', 'EXECUTE')),
  'launch_report is not executable by authenticated, anon or PUBLIC'
);

select pg_catalog.set_config('test.report', private.launch_report()::text, true);

select is(current_setting('test.report')::jsonb -> 'tables_without_rls', '[]'::jsonb,
  'every public table has row level security on');
select is(current_setting('test.report')::jsonb -> 'anon_relations', '[]'::jsonb,
  'anon holds no privilege on any public table or view');
select is(current_setting('test.report')::jsonb -> 'anon_functions', '[]'::jsonb,
  'anon can execute no public function');
select ok(
  (select bool_and(not (b ->> 'public')::boolean) from jsonb_array_elements(current_setting('test.report')::jsonb -> 'buckets') b)
    is not false,
  'no Storage bucket is public');
select ok(
  current_setting('test.report')::jsonb -> 'buckets' @> '[{"id": "checkins", "public": false}, {"id": "avatars", "public": false}]'::jsonb,
  'checkins and avatars buckets are listed as private');
select ok(
  (current_setting('test.report')::jsonb -> 'vault' ->> 'push_send_secret')::boolean
    and (current_setting('test.report')::jsonb -> 'vault' ->> 'storage_cleanup_secret')::boolean,
  'the migration-generated Vault secrets are reported present');
select ok(
  current_setting('test.report')::jsonb -> 'vault' ? 'push_send_url'
    and current_setting('test.report')::jsonb -> 'vault' ? 'storage_cleanup_url',
  'the CI-written Vault URLs are reported by name');
select ok(
  to_regclass('supabase_migrations.schema_migrations') is null
    or current_setting('test.report')::jsonb -> 'migrations' ? '20270107000000',
  'applied migrations include this one (where the history table exists)');
select is(jsonb_typeof(current_setting('test.report')::jsonb -> 'storage'), 'object',
  'storage usage is an object per bucket');

-- Probes: each kind of finding appears by name.
create table public.launch_probe_no_rls (id integer);
create function public.launch_probe_fn() returns integer language sql as 'select 1';
grant execute on function public.launch_probe_fn() to anon;
create view public.launch_probe_view as select 1 as x;
grant select on public.launch_probe_view to anon;

select pg_catalog.set_config('test.report', private.launch_report()::text, true);
select ok(current_setting('test.report')::jsonb -> 'tables_without_rls' ? 'launch_probe_no_rls',
  'a public table without RLS is reported');
select ok(current_setting('test.report')::jsonb -> 'anon_functions' ? 'public.launch_probe_fn()',
  'a public function anon can execute is reported');
select ok(current_setting('test.report')::jsonb -> 'anon_relations' ? 'launch_probe_view',
  'a public view anon can read is reported');

create table public.launch_probe_cols (id integer, secret text);
alter table public.launch_probe_cols enable row level security;
grant select (id) on public.launch_probe_cols to anon;
create sequence public.launch_probe_seq;
grant usage on sequence public.launch_probe_seq to anon;
select pg_catalog.set_config('test.report', private.launch_report()::text, true);
select ok(current_setting('test.report')::jsonb -> 'anon_relations' ? 'launch_probe_cols',
  'a column-level grant to anon is reported');
select ok(current_setting('test.report')::jsonb -> 'anon_relations' ? 'launch_probe_seq',
  'a public sequence anon can use is reported');

alter table public.launch_probe_no_rls enable row level security;
select ok(
  not (private.launch_report() -> 'tables_without_rls' ? 'launch_probe_no_rls'),
  'the table drops out once RLS is on');

select * from finish();
rollback;
