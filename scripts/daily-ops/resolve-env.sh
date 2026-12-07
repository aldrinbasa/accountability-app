#!/usr/bin/env bash
# Daily ops (Story 7.4): works out how to reach one hosted Supabase project.
#
# Uses the GitHub environment secrets SUPABASE_DB_URL, SUPABASE_URL and SUPABASE_ANON_KEY when they
# are set. Otherwise derives them from the secrets every environment already has:
#   SUPABASE_URL      https://<SUPABASE_PROJECT_REF>.supabase.co
#   SUPABASE_ANON_KEY Management API GET /v1/projects/{ref}/api-keys (name "anon")
#   SUPABASE_DB_URL   Management API GET /v1/projects/{ref}/config/database/pooler (session mode,
#                     port 5432, so pg_dump works) with SUPABASE_DB_PASSWORD; fallback: the pooler
#                     URL `supabase link` stores in supabase/.temp/pooler-url.
# Every value is masked before anything else can print it. The database URL never goes to
# GITHUB_ENV: it is written to "$OPS_DIR/db-url" (mode 0600) for the later steps.
#
# Env in: SUPABASE_PROJECT_REF, SUPABASE_ACCESS_TOKEN, SUPABASE_DB_PASSWORD (or the three direct
# secrets), OPS_DIR. Env out (GITHUB_ENV): SUPABASE_URL, SUPABASE_ANON_KEY.
set -euo pipefail

: "${OPS_DIR:?OPS_DIR is required}"
umask 077
mkdir -p "$OPS_DIR"

trimmed() { printf '%s' "${1:-}" | tr -d '[:space:]'; }

ref="$(trimmed "${SUPABASE_PROJECT_REF:-}")"
api="https://api.supabase.com/v1/projects/${ref}"

mgmt_get() {
  curl -sS --fail --max-time 30 -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN:-}" "$api/$1"
}

# 1. Project URL.
url="$(trimmed "${SUPABASE_URL:-}")"
if [ -z "$url" ]; then
  if [ -z "$ref" ]; then
    echo "::error::Neither SUPABASE_URL nor SUPABASE_PROJECT_REF is set in this environment."
    exit 1
  fi
  url="https://${ref}.supabase.co"
fi
url="${url%/}"

# 2. Anon key (public by design: it ships in the app; masked anyway).
anon="$(trimmed "${SUPABASE_ANON_KEY:-}")"
if [ -z "$anon" ] && [ -n "$ref" ] && [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  anon="$(mgmt_get 'api-keys' 2>/dev/null | jq -r 'map(select(.name == "anon")) | .[0].api_key // empty' || true)"
fi
if [ -n "$anon" ]; then
  echo "::add-mask::$anon"
else
  echo "::warning::No anon key (set SUPABASE_ANON_KEY, or SUPABASE_ACCESS_TOKEN + SUPABASE_PROJECT_REF). The keepalive requests go without one."
fi

# 3. Database URL.
db_url="$(trimmed "${SUPABASE_DB_URL:-}")"
if [ -z "$db_url" ]; then
  if [ -z "$ref" ] || [ -z "${SUPABASE_ACCESS_TOKEN:-}" ] || [ -z "${SUPABASE_DB_PASSWORD:-}" ]; then
    echo "::error::No database connection: set SUPABASE_DB_URL, or SUPABASE_PROJECT_REF + SUPABASE_ACCESS_TOKEN + SUPABASE_DB_PASSWORD, in this environment."
    exit 1
  fi
  pw_enc="$(jq -rn --arg p "$SUPABASE_DB_PASSWORD" '$p | @uri')"
  echo "::add-mask::$pw_enc"
  template="$(mgmt_get 'config/database/pooler' 2>/dev/null |
    jq -r 'map(select((.database_type // "PRIMARY") == "PRIMARY"))
      | (map(select((.connection_string // "") | test("pooler\\.supabase\\.com"))) + .)
      | .[0].connection_string // empty' || true)"
  if [ -z "$template" ]; then
    echo "Pooler config not readable from the Management API; trying supabase link."
    if supabase link --project-ref "$ref" --password "$SUPABASE_DB_PASSWORD" >/dev/null 2>&1 &&
      [ -s supabase/.temp/pooler-url ]; then
      template="$(cat supabase/.temp/pooler-url)"
    fi
  fi
  if [ -z "$template" ]; then
    echo "::error::Could not work out the database URL (Management API pooler config and supabase link both failed). Set SUPABASE_DB_URL in this environment."
    exit 1
  fi
  # postgresql://postgres.<ref>[:[YOUR-PASSWORD]]@<host>:<port>/postgres -> password in, port 5432
  # (Supavisor session mode; transaction mode on 6543 cannot run pg_dump).
  db_url="$(printf '%s' "$template" |
    sed -E "s#^(postgres(ql)?://[^:@/]+)(:[^@]*)?@#\\1:${pw_enc//&/\\&}@#; s#@([^:/]+):6543/#@\\1:5432/#")"
fi
echo "::add-mask::$db_url"
printf '%s' "$db_url" > "$OPS_DIR/db-url"

{
  echo "SUPABASE_URL=$url"
  echo "SUPABASE_ANON_KEY=$anon"
} >> "${GITHUB_ENV:-/dev/null}"
echo "Connection values resolved (project URL, anon key, database URL; all masked)."
