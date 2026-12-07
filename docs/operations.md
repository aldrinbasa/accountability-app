# Operations

How Proofy is watched, backed up and restored (Story 7.4). The workflow is
`.github/workflows/daily-ops.yml`; the scripts are in `scripts/daily-ops/`.

## The daily job

Runs at 06:17 UTC every day from `main` (GitHub only runs schedules from the default branch), and on
demand from Actions > Daily ops > Run workflow. For each hosted project (`dev` = proofy-dev, `prod` =
proofy-prod, one matrix job each, one failing never stops the other):

1. **Keepalive.** One request to the Auth health endpoint and one to the REST root. Supabase Free
   pauses a project after 7 days without activity; this keeps both awake. Auth must answer 200 and
   REST anything below 500, or the job fails.
2. **Health.** `select private.daily_health()` over `psql`. The job **fails** when:
   - the tick has not finished a fully clean run for over 10 minutes (`heartbeat.last_ok_at`), or never has;
   - the pg_cron job `proofy-tick` is missing or inactive;
   - the database cannot be reached.

   It only **warns** (the job stays green) for:
   - storage deletions stuck after 10 attempts (see below);
   - push notifications unsent for over 1 hour;
   - Auth emails in the last 24 hours at 80 or more (Resend Free allows 100 per day), or when that count cannot be read.

   The job summary shows `last_run_at`, `last_ok_at`, `last_error_step`, `last_error` and the counts.
   A failed run makes GitHub email the person who last changed the schedule line.
3. **Backup**, pass or fail: `supabase db dump` for roles, schema and data, each file encrypted with
   `gpg --symmetric` (AES256) using `BACKUP_PASSPHRASE`, uploaded as the artifact
   `db-backup-<env>-<run id>-<attempt>` kept for **30 days**. Plain dumps never leave the runner and are
   deleted at the end of the job. **Photos are not backed up** (accepted risk, AD-19).
4. **Restore check** (dev only): on a push that changes the ops files, or a manual run with "Also
   restore" ticked. The dump is restored into a bare local Supabase stack on the runner exactly as
   below, and the pgTAP suite runs against it.

Prod is only touched from `main`. On any other branch the job runs dev only, and a guard step fails a
prod job that is not on `main`.

The repository is public, so job logs and summaries are public. The report never holds paths, emails or
user ids, and error text has every UUID replaced by `<id>`.

## Secrets and settings

Per GitHub environment (`dev`, `prod`):

| Name | Needed? | What |
|---|---|---|
| `SUPABASE_PROJECT_REF`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` | already there | used to work out the three below when they are not set |
| `SUPABASE_DB_URL` | optional | session-mode pooler URL with the password (port 5432). Default: built from the Management API pooler config |
| `SUPABASE_URL` | optional | default `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | optional | default: read from the Management API |
| `BACKUP_PASSPHRASE` | **yes, for backups** | long random passphrase, e.g. `openssl rand -base64 48`. Keep a copy in your password manager: without it no backup can be read. Missing: dev warns, prod fails |

Repository variables (Settings > Secrets and variables > Actions > Variables):

| Name | What |
|---|---|
| `ALLOW_ENCRYPTED_BACKUP_ON_PUBLIC_REPO` | `true` lets the encrypted artifact be uploaded while the repo is public. Artifacts of a public repo can be downloaded by any signed-in GitHub user, so the passphrase is then the only protection. Without it (and while the repo is public) the dump is made and checked but not kept: dev warns, prod fails |
| `DAILY_OPS_PROD_ENVIRONMENT` | environment for the prod leg, default `prod`. `prod` has a required reviewer, so each daily prod run waits for an Approve click. To avoid that, create an environment without a reviewer (e.g. `prod-ops`) with the prod secrets above and name it here |

## Restore a backup

Needs Docker, the Supabase CLI (3.1.0), `psql` and `gpg`.

1. Download the artifact from the run (Actions > Daily ops > the run > Artifacts) and unzip it into an
   empty folder outside the repo, e.g. `~/proofy-restore/enc`.
2. Decrypt (asks for the passphrase):

   ```bash
   cd ~/proofy-restore
   for f in roles schema data; do gpg --output "$f.sql" --decrypt "enc/$f.sql.gpg"; done
   ```

3. **Into a local stack (to inspect or test):** start a bare stack. It must not apply the app's
   migrations (the schema dump brings everything) or create the config buckets (the data dump brings
   them). From the repo root:

   ```bash
   mkdir -p ~/proofy-restore/project/supabase/migrations
   awk '/^\[storage\.buckets\./{s=1;next} /^\[/{s=0} !s' supabase/config.toml > ~/proofy-restore/project/supabase/config.toml
   cp -R supabase/tests ~/proofy-restore/project/supabase/tests
   cp -R supabase/templates supabase/functions ~/proofy-restore/project/supabase/
   # match the hosted Auth/Storage/Postgres versions (the data dump fits the hosted Auth schema):
   supabase link --workdir ~/proofy-restore/project --project-ref <ref the dump came from>
   supabase start --workdir ~/proofy-restore/project \
     -x realtime,imgproxy,mailpit,postgrest,studio,edge-runtime,logflare,vector,supavisor
   ```

   (The same services the daily restore check starts; drop `-x ...` to get Studio and the API too.)

4. Load roles, schema and data in one transaction:

   ```bash
   cd ~/proofy-restore
   psql --single-transaction --variable ON_ERROR_STOP=1 \
     --file roles.sql --file schema.sql \
     --command 'SET session_replication_role = replica' \
     --file data.sql \
     --dbname postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres
   ```

   (`supabase_admin`, the local superuser: the data includes rows in tables the Storage and Auth
   services own, which `postgres` cannot write.)

5. The tick's pg_cron job is not in the dump. Schedule it again:

   ```bash
   psql postgresql://postgres:postgres@127.0.0.1:54322/postgres \
     -c "select cron.schedule('proofy-tick', '* * * * *', 'select private.tick()') where not exists (select 1 from cron.job where jobname = 'proofy-tick')"
   ```

6. Check: `supabase test db --workdir ~/proofy-restore/project` (the pgTAP suite passes), then
   `supabase stop --workdir ~/proofy-restore/project --no-backup`.
7. **Into a hosted project** (disaster recovery): create a new Supabase project, then run step 4 with
   `--dbname` set to its session-mode connection string (Dashboard > Connect), and step 5. Then:
   - **Vault.** The restored `vault.secrets` rows were encrypted with the old project's key and cannot
     be read. Delete them (`delete from vault.secrets where name in ('push_send_secret', 'push_send_url',
     'storage_cleanup_secret', 'storage_cleanup_url');`) and re-run the `do $$ ... $$` blocks that create
     `push_send_secret` (`20261226000000_push_send.sql`) and `storage_cleanup_secret`
     (`20270102000000_storage_cleanup.sql`).
   - **Migration history.** If `select count(*) from supabase_migrations.schema_migrations` is 0 (the
     dump did not carry it), mark every migration applied before any deploy, or the deploy re-runs them
     on the restored schema: `supabase migration repair --status applied <version> ...` with every
     version in `supabase/migrations`.
   - Point the GitHub environment secrets (`SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`, auth and
     VAPID secrets) at the new project and run the Supabase Deploy workflow. It pushes the auth config,
     the Edge Functions and their secrets, and writes `push_send_url` and `storage_cleanup_url` again.
   - Point the app's `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` (Vercel) at it.
   - Photos are gone (not backed up); the app shows them as it does any missing photo.
8. Delete the plain `.sql` files when done: they hold everyone's data.

## When the job fails or warns

- **Tick not finishing cleanly.** `last_error_step` and `last_error` say which step broke (1 sessions,
  2 time zones, 3 votes, 4 misses, 5 lock, 6 reminders and nudges, 7 retention). Look at the step's
  function in the latest migration that defines it; a failing step never stops the others, and only the
  lock step waits for steps 1-4.
- **pg_cron job missing or inactive.** Re-run the schedule line in step 5 above on the project (SQL
  editor), or `select cron.alter_job((select jobid from cron.job where jobname = 'proofy-tick'), active := true)`.
- **Stuck storage deletions.** `storage-cleanup` stops after 10 attempts. The summary lists each row's
  id, kind, reason and last error. A stuck `object` row of a deleted account also holds back that
  account's Auth-user delete. After fixing the cause (e.g. the Storage API was down), retry a row:

  ```sql
  update private.storage_deletions
  set attempts = 0, next_attempt_at = now(), last_error = null
  where id = '<id from the summary>' and done_at is null;
  ```

  If the object is truly gone already, mark it done instead: `set done_at = now()`.
- **Unsent pushes.** Check `push-send` logs in the Supabase dashboard, and that the VAPID secrets are
  set (CLAUDE.md, Where secrets live).
- **Auth emails near 100 a day.** Resend Free stops at 100. Look for a sign-up spike or abuse; the
  Auth rate limits (Story 7.3) cap it at 60 per hour. Blind spots: the count comes from
  `auth.audit_log_entries`, so it reads 0 if the project stops writing Auth audit logs to the database
  (Auth settings), and it does not count email-change emails. Resend's own dashboard is the real count.
- **Warnings send no email.** Only a failed job emails. Glance at the run summary now and then, or after
  any warning-worthy event (a Storage outage, a burst of sign-ups).
