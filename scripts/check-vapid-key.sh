#!/usr/bin/env bash
# Checks that a deployed Proofy build carries this environment's VAPID public key (Epic 6 retro
# A1, F6/F7). Vercel builds the app on its side with its own VITE_VAPID_PUBLIC_KEY, so CI never sees
# the client env: a missing key ships a build that reads "Not available here", and a key that
# differs from the server's VAPID_PUBLIC_KEY makes every push fail. This reads the live service
# worker's precache list (dist/sw.js, injectManifest), fetches each JS asset and looks for the key
# with a fixed-string grep. The key itself is never printed.
#
# Usage: scripts/check-vapid-key.sh <base-url> <warn|fail>
#   env VAPID_PUBLIC_KEY  the environment's GitHub secret (the server-side public key)
# warn: problems are GitHub warnings, exit 0 (dev). fail: problems are errors, exit 1 (prod).
set -uo pipefail

base="${1:?usage: check-vapid-key.sh <base-url> <warn|fail>}"
mode="${2:?usage: check-vapid-key.sh <base-url> <warn|fail>}"
base="${base%/}"
attempts="${VAPID_CHECK_ATTEMPTS:-3}"
wait_seconds="${VAPID_CHECK_WAIT:-15}"

report() {
  if [ "$mode" = "fail" ]; then
    echo "::error::$1"
    exit 1
  fi
  echo "::warning::$1"
  exit 0
}

if [ "$mode" != "warn" ] && [ "$mode" != "fail" ]; then
  echo "::error::check-vapid-key.sh: mode must be warn or fail, got '$mode'"
  exit 2
fi

# Whitespace (a pasted trailing newline) would split or empty the grep pattern: strip it first.
key="$(printf '%s' "${VAPID_PUBLIC_KEY:-}" | tr -d '[:space:]')"
if [ -z "$key" ]; then
  report "No VAPID_PUBLIC_KEY secret in this environment, so the deployed app's push key can't be checked. Add the environment's VAPID pair (see CLAUDE.md, Where secrets live)."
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
  # Precache entries look like {"revision":…,"url":"assets/index-….js"} (quotes on the key optional).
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
    # Read whole, then grep (a grep -q that stops early would break a curl pipe under pipefail).
    body="$(fetch "$url")" || continue
    fetched=$((fetched + 1))
    if grep -qF -e "$key" <<< "$body"; then
      echo "Found the environment's VAPID public key in $asset"
      return 0
    fi
  done <<< "$assets"
  if [ "$fetched" -eq 0 ]; then
    echo "Could not fetch any JS asset"
    return 2
  fi
  echo "Checked $fetched JS assets; none holds the key"
  return 1
}

result=2
for attempt in $(seq 1 "$attempts"); do
  check_once
  result=$?
  [ "$result" -eq 0 ] && break
  if [ "$attempt" -lt "$attempts" ]; then
    echo "Attempt $attempt of $attempts did not find the key; retrying in ${wait_seconds}s"
    sleep "$wait_seconds"
  fi
done

if [ "$result" -eq 0 ]; then
  echo "The app at $base carries this environment's VAPID public key."
  exit 0
fi
if [ "$result" -eq 2 ]; then
  report "Couldn't read the deployed app at $base to check its VAPID public key."
fi
report "The app at $base does not carry this environment's VAPID_PUBLIC_KEY: Vercel's VITE_VAPID_PUBLIC_KEY is missing or differs. Push will read \"Not available here\", or every push will fail. Set it in Vercel (same public key as the GitHub secret) and redeploy."
