#!/usr/bin/env bash
# Daily ops (Story 7.4): loads a backup into a database that already has this repo's migrations
# (a local stack after `supabase start`, or a new hosted project after `supabase db push`).
#
# Usage: scripts/daily-ops/load-data.sh <dir-with-roles.sql-and-data.sql> <db-url>
#
# Why not schema.sql: `supabase db dump` leaves out the Supabase-managed schemas, so the schema dump
# misses the app's Storage policies, and objects it creates pick up the target's default privileges
# instead of the security baseline's. The migrations rebuild all of that exactly; the dump then only
# brings the rows. schema.sql stays in the backup as a reference.
#
# Steps, in one transaction with triggers off (session_replication_role = replica):
#   1. roles.sql (custom roles, if any);
#   2. TRUNCATE every table the data dump fills (rows the migrations or services seeded, e.g. the
#      heartbeat row, presets, buckets), then the dump's rows;
#   3. never Vault: its rows are encrypted with the source project's key, so the target keeps the
#      secrets its own migrations generated. COPY blocks with no rows are dropped too (an empty
#      service-owned table such as storage.buckets_vectors would otherwise need a write grant).
# Prints only counts and ERROR lines (UUIDs redacted): the repo's logs are public.
set -uo pipefail

dir="${1:?usage: load-data.sh <dir> <db-url>}"
db="${2:?usage: load-data.sh <dir> <db-url>}"
umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

redact() { sed -E 's/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/<id>/g' | cut -c1-240; }

# Drop Vault and empty COPY blocks; list the tables that keep rows.
awk -v tables="$work/tables" '
  in_copy {
    if ($0 == "\\.") {
      if (keep && n > 1) { for (i = 1; i <= n; i++) print buf[i]; print $0; print tbl > tables }
      in_copy = 0; n = 0; next
    }
    if (keep) buf[++n] = $0
    next
  }
  /^COPY / {
    tbl = $2; sub(/\(.*/, "", tbl)
    keep = (tbl !~ /^"?vault"?\./)
    in_copy = 1; n = 0
    if (keep) buf[++n] = $0
    next
  }
  { print }
' "$dir/data.sql" > "$work/data.sql"

if [ ! -s "$work/tables" ]; then
  echo "::error::The data dump has no rows to load."
  exit 1
fi
truncate_list="$(sort -u "$work/tables" | paste -sd, -)"
echo "Loading rows into $(sort -u "$work/tables" | wc -l) tables (Vault skipped)."

if ! psql -X -q --single-transaction -v ON_ERROR_STOP=1 \
  --file "$dir/roles.sql" \
  --command 'SET session_replication_role = replica' \
  --command "TRUNCATE $truncate_list CASCADE" \
  --file "$work/data.sql" --dbname "$db" > /dev/null 2> "$work/load.err"; then
  echo "::error::Loading the data failed:"
  # Only psql's own ERROR lines, cut before any quoted value (DETAIL/CONTEXT lines can hold rows).
  grep -E '^psql:[^ ]+: ERROR: ' "$work/load.err" | sed -E 's/: ".*$/: "..."/' | head -n 10 | redact
  exit 1
fi
echo "Data loaded."
