#!/usr/bin/env bash
# Daily ops (Story 7.4): keepalive requests and the health report for one hosted project.
#
# 1. Keepalive (Supabase Free pauses a project after 7 days without activity): GET the Auth health
#    endpoint and the REST root with the anon key. Auth must answer 200; REST any status below 500.
# 2. Health: `select private.daily_health()` over psql (migration 20270105000000_daily_health.sql
#    decides what is a failure and what is a warning).
# Everything goes to the job summary (public: the repo is public, and the report holds no paths,
# emails or user ids). Exit 1 on any failure; warnings never fail.
#
# Usage: scripts/daily-ops/health.sh <target-name>
# Env: SUPABASE_URL, SUPABASE_ANON_KEY (may be empty), OPS_DIR (holds db-url), GITHUB_STEP_SUMMARY.
set -uo pipefail

target="${1:?usage: health.sh <target-name>}"
: "${OPS_DIR:?OPS_DIR is required}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
failed=0

fail() {
  echo "::error::[$target] $1"
  printf -- '- :x: %s\n' "$1" >> "$summary"
  failed=1
}
warn() {
  echo "::warning::[$target] $1"
  printf -- '- :warning: %s\n' "$1" >> "$summary"
}

http_code() {
  local args=(-sS -o /dev/null -w '%{http_code}' --max-time 30)
  if [ -n "${SUPABASE_ANON_KEY:-}" ]; then
    args+=(-H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $SUPABASE_ANON_KEY")
  fi
  curl "${args[@]}" "$1" 2>/dev/null || true
}

{
  echo "## Daily ops: $target"
  echo
  echo "### Keepalive"
} >> "$summary"

auth_code="$(http_code "$SUPABASE_URL/auth/v1/health")"
rest_code="$(http_code "$SUPABASE_URL/rest/v1/")"
printf -- '- Auth health: HTTP %s\n- REST root: HTTP %s\n' "${auth_code:-none}" "${rest_code:-none}" >> "$summary"
if [ "$auth_code" != "200" ]; then
  fail "Auth health answered HTTP ${auth_code:-none} (expected 200)."
fi
case "$rest_code" in
  [1-4][0-9][0-9]) ;;
  *) fail "REST answered HTTP ${rest_code:-none} (expected any status below 500)." ;;
esac

printf '\n### Health\n' >> "$summary"
report_file="$OPS_DIR/health.json"
if ! PGCONNECT_TIMEOUT=30 psql "$(cat "$OPS_DIR/db-url")" -X -A -t -q -v ON_ERROR_STOP=1 \
  -c 'select private.daily_health()' > "$report_file" 2> "$OPS_DIR/psql.err"; then
  # psql errors name the host at most; the password is masked either way.
  fail "Could not read the health report over psql: $(head -c 300 "$OPS_DIR/psql.err" | tr '\n' ' ')"
  exit 1
fi
if ! jq -e . "$report_file" > /dev/null 2>&1; then
  fail "The health report was not JSON."
  exit 1
fi

jq -r '
  def v: if . == null then "(none)" else tostring end;
  "| Field | Value |",
  "|---|---|",
  "| checked_at | \(.checked_at | v) |",
  "| last_run_at | \(.last_run_at | v) |",
  "| last_ok_at | \(.last_ok_at | v) |",
  "| last_error_step | \(.last_error_step | v) |",
  "| last_error | \(.last_error | v | gsub("\\|"; "/") | gsub("\n"; " ")) |",
  "| last_error_at | \(.last_error_at | v) |",
  "| pg_cron proofy-tick | \(.tick_job | v) |",
  "| stuck storage deletions | \(.stuck_deletions | v) |",
  "| push rows unsent > 1 h | \(.unsent_push | v) |",
  "| Auth emails, last 24 h | \(.auth_emails_24h | v) / 100 |",
  ""
' "$report_file" >> "$summary"

while IFS= read -r line; do
  [ -n "$line" ] && fail "$line"
done < <(jq -r '.failures[]' "$report_file")
while IFS= read -r line; do
  [ -n "$line" ] && warn "$line"
done < <(jq -r '.warnings[]' "$report_file")

if [ "$(jq '.stuck_rows | length' "$report_file")" -gt 0 ]; then
  {
    echo
    echo "#### Stuck storage deletions (first 20; see docs/operations.md)"
    echo
    echo "| id | kind | bucket | reason | attempts | deleted account | last error |"
    echo "|---|---|---|---|---|---|---|"
    jq -r '.stuck_rows[] | "| \(.id) | \(.kind) | \(.bucket) | \(.reason) | \(.attempts) | \(.has_user) | \(.last_error // "" | gsub("\\|"; "/") | gsub("\n"; " ")) |"' "$report_file"
  } >> "$summary"
fi

if [ "$failed" -eq 0 ]; then
  echo "[$target] healthy."
  printf '\n**Healthy.**\n' >> "$summary"
fi
exit "$failed"
