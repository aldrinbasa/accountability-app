#!/usr/bin/env bash
# Daily ops (Story 7.4): proves a backup restores. Loads roles.sql, schema.sql and data.sql into a
# bare local Supabase stack on this runner (no migrations, no config buckets, so it matches a fresh
# hosted project), the way docs/operations.md describes, then runs the app's pgTAP suite against it.
#
# Usage: scripts/daily-ops/restore-check.sh <dir-with-plain-dumps>
# Run from the repository root. The repo is public, so nothing here prints a row: psql errors are
# reduced to their ERROR lines with UUIDs redacted, and pgTAP diagnostics (have/want) are dropped.
set -uo pipefail

dumps="${1:?usage: restore-check.sh <dir>}"
work="${RUNNER_TEMP:-/tmp}/restore-project"
local_db="postgresql://postgres:postgres@127.0.0.1:54322/postgres"
# The restore loads rows into tables owned by the Storage and Auth services (e.g. storage.buckets_vectors),
# which `postgres` may not write; the local stack's superuser can.
local_admin_db="postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres"
umask 077

redact() { sed -E 's/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/<id>/g' | cut -c1-240; }

# 1. A bare project: this repo's config.toml without the [storage.buckets.*] tables (a fresh hosted
#    project has no buckets; the dump brings them), an empty migrations folder, the pgTAP tests, and
#    the email templates and functions folder config.toml refers to.
rm -rf "$work"
mkdir -p "$work/supabase/migrations"
awk '
  /^\[storage\.buckets\./ { skip = 1; next }
  /^\[/ { skip = 0 }
  !skip { print }
' supabase/config.toml > "$work/supabase/config.toml"
cp -R supabase/tests "$work/supabase/tests"
# config.toml points at the email templates and the Edge Functions; the CLI checks those paths.
cp -R supabase/templates "$work/supabase/templates"
cp -R supabase/functions "$work/supabase/functions"

# Stop the stack however this ends (matters when run by hand; a CI runner is thrown away anyway).
trap 'supabase stop --workdir "$work" --no-backup > /dev/null 2>&1 || true' EXIT

# Match the hosted service versions (Auth, Storage, Postgres): the data dump fits the hosted Auth
# schema, which can be newer than the CLI's default images. `supabase link` records them in
# supabase/.temp, and `supabase start` then uses them. Optional (env SUPABASE_PROJECT_REF,
# SUPABASE_ACCESS_TOKEN, SUPABASE_DB_PASSWORD); without it the CLI defaults are used.
if [ -n "${SUPABASE_PROJECT_REF:-}" ] && [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  if supabase link --workdir "$work" --project-ref "$SUPABASE_PROJECT_REF" \
    ${SUPABASE_DB_PASSWORD:+--password "$SUPABASE_DB_PASSWORD"} > "$work/link.log" 2>&1; then
    echo "Local service versions pinned to the hosted project's."
  else
    echo "::warning::supabase link failed; the local stack uses the CLI's default service versions."
  fi
fi

echo "Starting a bare local Supabase stack..."
if ! supabase start --workdir "$work" \
  -x realtime,imgproxy,mailpit,postgrest,studio,edge-runtime,logflare,vector,supavisor > "$work/start.log" 2>&1; then
  echo "::error::supabase start failed:"
  grep -vE 'Pull complete|Pulling|Waiting|Downloading|Extracting|Verifying|Digest:|Status:|Already exists|^public\.ecr' "$work/start.log" | tail -n 25 | redact
  exit 1
fi

# 2. Restore (Supabase's CLI restore recipe): one transaction, stop on the first error, triggers
#    off while the data loads.
echo "Restoring roles, schema and data..."
if ! psql -X -q --single-transaction -v ON_ERROR_STOP=1 \
  --file "$dumps/roles.sql" --file "$dumps/schema.sql" \
  --command 'SET session_replication_role = replica' \
  --file "$dumps/data.sql" --dbname "$local_admin_db" > /dev/null 2> "$work/restore.err"; then
  echo "::error::The restore failed:"
  grep -E 'ERROR' "$work/restore.err" | head -n 10 | redact
  exit 1
fi

# 3. The tick's pg_cron job lives in the cron schema, which the dump does not carry: schedule it
#    again, exactly as 20261121000000_tick.sql does.
if ! psql -X -q -t -A -v ON_ERROR_STOP=1 --dbname "$local_db" -c \
  "select cron.schedule('proofy-tick', '* * * * *', 'select private.tick()') where not exists (select 1 from cron.job where jobname = 'proofy-tick')" > /dev/null 2> "$work/cron.err"; then
  echo "::error::Could not schedule proofy-tick in the restored database:"
  head -n 5 "$work/cron.err" | redact
  exit 1
fi

counts="$(psql -X -q -t -A -F ' ' --dbname "$local_db" -c \
  "select (select count(*) from auth.users), (select count(*) from public.groups), (select count(*) from public.checkins)" 2>/dev/null || true)"
read -r n_users n_groups n_checkins <<< "${counts:-x x x}"
echo "Restored: ${n_users} users, ${n_groups} groups, ${n_checkins} check-ins."
{
  echo
  echo "### Restore check"
  echo
  echo "Restored into a bare local stack: ${n_users} users, ${n_groups} groups, ${n_checkins} check-ins."
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
if ! [ "${n_users:-x}" -ge 1 ] 2>/dev/null || ! [ "${n_groups:-x}" -ge 1 ] 2>/dev/null; then
  echo "::error::The restored database has no users or no groups; the data did not load."
  exit 1
fi

# 4. The app's pgTAP suite against the restored database.
echo "Running pgTAP against the restored database..."
status=0
supabase test db --workdir "$work" > "$work/pgtap.log" 2>&1 || status=$?
# Allow-list only: per-file results, totals and failed-test names. Diagnostics, psql DETAIL/CONTEXT
# lines and error text may quote restored data, so they never print (the repo's logs are public).
grep -E '\.sql \.\.|^(All tests|Files=|Result:|Failed |Test Summary|Wstat|Parse errors)|^[[:space:]]*#[[:space:]]+Failed test|^[^ ]+\.sql +\(Wstat'   "$work/pgtap.log" | redact
if [ "$status" -ne 0 ]; then
  echo "::error::pgTAP failed against the restored database."
  echo "- :x: pgTAP failed against the restored database." >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 1
fi
echo "- pgTAP passed against the restored database." >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
