#!/usr/bin/env bash
# Story 7.3: checks that the hosted project's Auth rate limits match supabase/config.toml's
# [auth.rate_limit] table. `supabase config push` applies them through the Management API (the CLI
# maps sign_in_sign_ups -> rate_limit_otp, token_verifications -> rate_limit_verify, and the others
# by name); this reads them back from GET /v1/projects/{ref}/config/auth and compares, so a value
# the API silently refused or someone changed in the dashboard shows up in the run.
#
# Usage: scripts/check-auth-rate-limits.sh <warn|fail>
#   env SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF
# warn: problems are GitHub warnings, exit 0 (dev). fail: problems are errors, exit 1 (prod).
set -uo pipefail

mode="${1:?usage: check-auth-rate-limits.sh <warn|fail>}"
config="${CONFIG_TOML:-supabase/config.toml}"

report() {
  if [ "$mode" = "fail" ]; then
    echo "::error::$1"
    exit 1
  fi
  echo "::warning::$1"
  exit 0
}

if [ "$mode" != "warn" ] && [ "$mode" != "fail" ]; then
  echo "::error::check-auth-rate-limits.sh: mode must be warn or fail, got '$mode'"
  exit 2
fi

# The value of `key = <int>` inside [auth.rate_limit] (comments and other tables ignored).
toml_value() {
  awk -v key="$1" '
    /^\[/ { in_table = ($0 == "[auth.rate_limit]") ; next }
    in_table {
      line = $0
      sub(/#.*/, "", line)
      if (match(line, "^[[:space:]]*" key "[[:space:]]*=[[:space:]]*[0-9]+")) {
        value = substr(line, RSTART, RLENGTH)
        sub(/.*=[[:space:]]*/, "", value)
        print value
        exit
      }
    }
  ' "$config"
}

if ! remote="$(curl -sS --fail --max-time 30 -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN:-}" \
    "https://api.supabase.com/v1/projects/${SUPABASE_PROJECT_REF:-}/config/auth")"; then
  report "Couldn't read the hosted Auth config to check its rate limits."
fi

mismatches=""
# config.toml key : Management API field
for pair in email_sent:rate_limit_email_sent sign_in_sign_ups:rate_limit_otp \
  token_verifications:rate_limit_verify token_refresh:rate_limit_token_refresh; do
  key="${pair%%:*}"
  field="${pair##*:}"
  want="$(toml_value "$key")"
  if [ -z "$want" ]; then
    report "supabase/config.toml has no [auth.rate_limit] $key."
  fi
  have="$(printf '%s' "$remote" | jq -r --arg f "$field" '.[$f] // empty')"
  echo "$key: config.toml $want, hosted ${have:-unset}"
  if [ "$have" != "$want" ]; then
    mismatches="$mismatches $key (config.toml $want, hosted ${have:-unset})"
  fi
done

if [ -n "$mismatches" ]; then
  report "Hosted Auth rate limits differ from supabase/config.toml:$mismatches. Re-run the deploy, or set them under Authentication > Rate Limits."
fi
echo "Hosted Auth rate limits match supabase/config.toml."
