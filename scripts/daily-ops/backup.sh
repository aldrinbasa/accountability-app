#!/usr/bin/env bash
# Daily ops (Story 7.4): database backup for one hosted project. Photos are not backed up
# (accepted risk, AD-19).
#
#   backup.sh dump    <dir>   supabase db dump: roles.sql, schema.sql, data.sql (plain, mode 0600)
#   backup.sh encrypt <dir>   gpg --symmetric (AES256) each file with BACKUP_PASSPHRASE into
#                             <dir>/encrypted/*.sql.gpg, then deletes the plain files
#   backup.sh decrypt <dir> <out-dir>   the reverse, for a restore (docs/operations.md)
#
# Nothing here prints a dump line or the connection string (the URL is read from "$OPS_DIR/db-url"
# and masked). The caller deletes <dir> in an always() step.
set -euo pipefail

cmd="${1:?usage: backup.sh <dump|encrypt> <dir>}"
dir="${2:?usage: backup.sh <dump|encrypt> <dir>}"
umask 077

case "$cmd" in
  dump)
    : "${OPS_DIR:?OPS_DIR is required}"
    mkdir -p "$dir"
    db_url="$(cat "$OPS_DIR/db-url")"
    # Output goes to a log that is shown only on failure (the CLI prints progress, never rows).
    log="$dir/dump.log"
    status=0
    {
      supabase db dump --db-url "$db_url" -f "$dir/roles.sql" --role-only &&
        supabase db dump --db-url "$db_url" -f "$dir/schema.sql" &&
        supabase db dump --db-url "$db_url" -f "$dir/data.sql" --use-copy --data-only
    } > "$log" 2>&1 || status=$?
    if [ "$status" -ne 0 ]; then
      echo "::error::supabase db dump failed (exit $status). Last lines:"
      tail -n 15 "$log" | cut -c1-300
      exit "$status"
    fi
    rm -f "$log"
    for f in roles schema data; do
      if [ ! -s "$dir/$f.sql" ]; then
        echo "::error::The $f dump is empty."
        exit 1
      fi
    done
    echo "Dumped roles ($(wc -c < "$dir/roles.sql") bytes), schema ($(wc -c < "$dir/schema.sql") bytes) and data ($(wc -c < "$dir/data.sql") bytes)."
    ;;
  encrypt)
    if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
      echo "::error::BACKUP_PASSPHRASE is not set."
      exit 1
    fi
    mkdir -p "$dir/encrypted"
    for f in roles schema data; do
      # The passphrase goes through fd 3, never argv or a file.
      gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
        --symmetric --cipher-algo AES256 --output "$dir/encrypted/$f.sql.gpg" "$dir/$f.sql" \
        3< <(printf '%s' "$BACKUP_PASSPHRASE")
      rm -f "$dir/$f.sql"
    done
    echo "Encrypted roles.sql.gpg, schema.sql.gpg and data.sql.gpg; plain dumps deleted."
    ;;
  decrypt)
    # backup.sh decrypt <dir-with-gpg-files> <out-dir>: the restore path (docs/operations.md).
    out="${3:?usage: backup.sh decrypt <dir> <out-dir>}"
    if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
      echo "::error::BACKUP_PASSPHRASE is not set."
      exit 1
    fi
    mkdir -p "$out"
    for f in roles schema data; do
      gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
        --decrypt --output "$out/$f.sql" "$dir/$f.sql.gpg" 3< <(printf '%s' "$BACKUP_PASSPHRASE")
    done
    echo "Decrypted roles.sql, schema.sql and data.sql."
    ;;
  *)
    echo "::error::backup.sh: unknown command '$cmd'"
    exit 1
    ;;
esac
