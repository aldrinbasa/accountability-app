#!/usr/bin/env bash
# Daily ops (Story 7.4): proves a backup restores. Starts a local Supabase stack on this runner with
# this checkout's migrations (the schema of the commit deployed to the dumped project), loads the
# dump's rows with scripts/daily-ops/load-data.sh, the way docs/operations.md describes, then runs the
# app's pgTAP suite against it.
#
# Usage: scripts/daily-ops/restore-check.sh <dir-with-plain-dumps>
# Run from the repository root. The repo is public, so nothing here prints a row: errors are reduced
# to their ERROR lines with UUIDs redacted, and pgTAP prints only results and failed-test names.
set -uo pipefail

dumps="${1:?usage: restore-check.sh <dir>}"
work="${RUNNER_TEMP:-/tmp}/restore-project"
local_db="postgresql://postgres:postgres@127.0.0.1:54322/postgres"
# The rows include tables owned by the Storage and Auth services, which `postgres` may not write; the
# local stack's superuser can.
local_admin_db="postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres"
umask 077

redact() { sed -E 's/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/<id>/g' | cut -c1-240; }

# 1. A copy of this repo's supabase folder (config, migrations, templates, functions, tests), without
#    any link state.
rm -rf "$work"
mkdir -p "$work"
cp -R supabase "$work/supabase"
rm -rf "$work/supabase/.temp" "$work/supabase/.branches"

# Stop the stack however this ends (matters when run by hand; a CI runner is thrown away anyway).
trap 'supabase stop --workdir "$work" --no-backup > /dev/null 2>&1 || true' EXIT

# Match the hosted service versions (Auth, Storage, Postgres): the data dump fits the hosted Auth
# schema, which can be newer than the CLI's default images. `supabase link` records them in
# supabase/.temp (from the Management API), and `supabase start` then uses them. No database
# password, so the link never connects to the hosted database. Optional (env SUPABASE_PROJECT_REF,
# SUPABASE_ACCESS_TOKEN); without it the CLI's default service versions are used.
if [ -n "${SUPABASE_PROJECT_REF:-}" ] && [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  if env -u SUPABASE_DB_PASSWORD supabase link --workdir "$work" --project-ref "$SUPABASE_PROJECT_REF" \
    < /dev/null > "$work/link.log" 2>&1; then
    echo "Local service versions pinned to the hosted project's."
  else
    echo "::warning::supabase link failed; the local stack uses the CLI's default service versions."
  fi
fi

echo "Starting a local Supabase stack with this checkout's migrations..."
if ! supabase start --workdir "$work" \
  -x realtime,imgproxy,mailpit,postgrest,studio,edge-runtime,logflare,vector,supavisor > "$work/start.log" 2>&1; then
  echo "::error::supabase start failed:"
  grep -vE 'Pull complete|Pulling|Waiting|Downloading|Extracting|Verifying|Digest:|Status:|Already exists|^public\.ecr' "$work/start.log" | tail -n 25 | redact
  exit 1
fi

# 2. The rows.
echo "Loading the backup's rows..."
bash scripts/daily-ops/load-data.sh "$dumps" "$local_admin_db" || exit 1

counts="$(psql -X -q -t -A -F ' ' --dbname "$local_db" -c \
  "select (select count(*) from auth.users), (select count(*) from public.groups), (select count(*) from public.checkins)" 2>/dev/null || true)"
read -r n_users n_groups n_checkins <<< "${counts:-x x x}"
echo "Restored: ${n_users} users, ${n_groups} groups, ${n_checkins} check-ins."
{
  echo
  echo "### Restore check"
  echo
  echo "Restored into a local stack: ${n_users} users, ${n_groups} groups, ${n_checkins} check-ins."
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
if ! [ "${n_users:-x}" -ge 1 ] 2>/dev/null || ! [ "${n_groups:-x}" -ge 1 ] 2>/dev/null; then
  echo "::error::The restored database has no users or no groups; the data did not load."
  exit 1
fi

# 3. The app's pgTAP suite against the restored database.
#    Test files must not assume an empty database: global counts are scoped to the file's own groups
#    (e.g. a `pre_groups` snapshot) or clear the rows they count inside their transaction.
echo "Running pgTAP against the restored database..."
status=0
supabase test db --workdir "$work" > "$work/pgtap.log" 2>&1 || status=$?
# Allow-list only: per-file results, totals and failed-test names. Diagnostics, psql DETAIL/CONTEXT
# lines and error text may quote restored data, so they never print (the repo's logs are public).
grep -E '\.sql \.\.|^(All tests|Files=|Result:|Failed |Test Summary|Wstat|Parse errors)|^[[:space:]]*#[[:space:]]+Failed test|^[^ ]+\.sql +\(Wstat' \
  "$work/pgtap.log" | redact
if [ "$status" -ne 0 ]; then
  echo "::error::pgTAP failed against the restored database."
  echo "- :x: pgTAP failed against the restored database." >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 1
fi
echo "- pgTAP passed against the restored database." >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
