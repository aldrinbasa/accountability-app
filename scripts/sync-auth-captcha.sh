#!/usr/bin/env bash
# Story 7.3: switches the hosted project's sign-in captcha (Cloudflare Turnstile) to match what the
# live app can do, after the app deploy. Captcha on with an app that has no widget would break every
# email sign-in, so it is on only when:
#   - this environment has both GitHub secrets, AUTH_CAPTCHA_SECRET (Turnstile secret key) and
#     TURNSTILE_SITE_KEY (the same site key Vercel builds in as VITE_TURNSTILE_SITE_KEY), and
#   - the live build at <base-url> carries that site key (read like scripts/check-vapid-key.sh: the
#     service worker's precache list, then each JS asset, fixed-string grep; the key is never printed).
# Otherwise it is switched off. Changes go through PATCH /v1/projects/{ref}/config/auth with the
# request body in a 0600 temp file (the secret never reaches argv or the log).
#
# Usage: scripts/sync-auth-captcha.sh <base-url> <warn|fail>
#   env SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF, AUTH_CAPTCHA_SECRET, TURNSTILE_SITE_KEY
# warn: problems are GitHub warnings, exit 0 (dev). fail: problems are errors, exit 1 (prod), after
# the captcha has been switched off so sign-in keeps working.
set -uo pipefail

base="${1:?usage: sync-auth-captcha.sh <base-url> <warn|fail>}"
mode="${2:?usage: sync-auth-captcha.sh <base-url> <warn|fail>}"
base="${base%/}"
attempts="${CAPTCHA_CHECK_ATTEMPTS:-3}"
wait_seconds="${CAPTCHA_CHECK_WAIT:-15}"
api="https://api.supabase.com/v1/projects/${SUPABASE_PROJECT_REF:-}/config/auth"

report() {
  if [ "$mode" = "fail" ]; then
    echo "::error::$1"
    exit 1
  fi
  echo "::warning::$1"
  exit 0
}

if [ "$mode" != "warn" ] && [ "$mode" != "fail" ]; then
  echo "::error::sync-auth-captcha.sh: mode must be warn or fail, got '$mode'"
  exit 2
fi

secret="$(printf '%s' "${AUTH_CAPTCHA_SECRET:-}" | tr -d '[:space:]')"
site_key="$(printf '%s' "${TURNSTILE_SITE_KEY:-}" | tr -d '[:space:]')"

current_state() {
  curl -sS --fail --max-time 30 -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN:-}" "$api" |
    jq -r '.security_captcha_enabled'
}

# PATCH the captcha settings: $1 = true | false.
set_captcha() {
  local body status=0
  umask 077
  body="$(mktemp "${RUNNER_TEMP:-/tmp}/captcha.XXXXXX")"
  if [ "$1" = "true" ]; then
    # Read from the environment, so the secret never reaches jq's argv.
    CAPTCHA_SECRET="$secret" jq -n \
      '{security_captcha_enabled: true, security_captcha_provider: "turnstile", security_captcha_secret: env.CAPTCHA_SECRET}' > "$body"
  else
    jq -n '{security_captcha_enabled: false}' > "$body"
  fi
  curl -sS --fail --max-time 30 -o /dev/null -X PATCH \
    -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN:-}" -H "Content-Type: application/json" \
    --data-binary "@$body" "$api" || status=$?
  rm -f "$body"
  return $status
}

turn_off_if_on() {
  local state
  state="$(current_state)" || state="unknown"
  if [ "$state" = "false" ]; then
    return 0
  fi
  if set_captcha false; then
    echo "Sign-in captcha switched off."
    return 0
  fi
  echo "::warning::Could not switch the sign-in captcha off (state: $state)."
  return 1
}

if [ -z "$secret" ] || [ -z "$site_key" ]; then
  echo "::notice::No AUTH_CAPTCHA_SECRET / TURNSTILE_SITE_KEY pair in this environment: the sign-in captcha stays off. Add both (and VITE_TURNSTILE_SITE_KEY in Vercel) to turn it on."
  turn_off_if_on || true
  exit 0
fi

fetch() {
  curl -sS --fail --max-time 30 -H 'Cache-Control: no-cache' "$1"
}

# 0 = found, 1 = not found, 2 = could not read the build.
check_once() {
  local sw assets asset url body fetched=0
  if ! sw="$(fetch "$base/sw.js")"; then
    echo "Could not fetch $base/sw.js"
    return 2
  fi
  assets="$(printf '%s' "$sw" | grep -oE '"?url"?:"[^"]+\.js"' | sed -E 's/^"?url"?:"//; s/"$//' | sort -u)"
  if [ -z "$assets" ]; then
    echo "No JS assets in the service worker's precache list"
    return 2
  fi
  while IFS= read -r asset; do
    [ -z "$asset" ] && continue
    case "$asset" in
      http://* | https://*) url="$asset" ;;
      /*) url="$base$asset" ;;
      *) url="$base/$asset" ;;
    esac
    body="$(fetch "$url")" || continue
    fetched=$((fetched + 1))
    if grep -qF -e "$site_key" <<< "$body"; then
      echo "Found the environment's Turnstile site key in $asset"
      return 0
    fi
  done <<< "$assets"
  if [ "$fetched" -eq 0 ]; then
    echo "Could not fetch any JS asset"
    return 2
  fi
  echo "Checked $fetched JS assets; none holds the site key"
  return 1
}

result=2
for attempt in $(seq 1 "$attempts"); do
  check_once
  result=$?
  [ "$result" -eq 0 ] && break
  if [ "$attempt" -lt "$attempts" ]; then
    echo "Attempt $attempt of $attempts did not find the site key; retrying in ${wait_seconds}s"
    sleep "$wait_seconds"
  fi
done

if [ "$result" -eq 2 ]; then
  # Unreadable build: change nothing (a working state stays as it is).
  report "Couldn't read the deployed app at $base, so the sign-in captcha was left as it was."
fi

if [ "$result" -eq 1 ]; then
  turn_off_if_on || true
  report "The app at $base does not carry this environment's TURNSTILE_SITE_KEY (Vercel's VITE_TURNSTILE_SITE_KEY is missing or differs), so the sign-in captcha is off. Set it in Vercel (same site key as the GitHub secret) and redeploy."
fi

if set_captcha true; then
  echo "Sign-in captcha is on (Turnstile) for this project."
  exit 0
fi
report "Could not switch the sign-in captcha on through the Management API."
