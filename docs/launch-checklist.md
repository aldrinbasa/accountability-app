# Launch checklist

The recorded pass before Proofy goes public (Story 7.6). It lists everything production needs, the
order of the merges, and one row per check with the date, the device or setting, the result and a
note. The automated half runs in CI (see [The launch check](#the-launch-check)); the rest is done by
hand on real phones and recorded here.

How to fill a row:

- **Result** is `pass`, `fail` or `not verified`. Every row starts as `not verified`.
- **Device or setting** names the phone and OS version, the browser, or the dashboard setting checked.
- A `fail` needs either a linked fix (commit, PR or issue) or a written decision to accept it in the note.
- Never paste a secret value, a key, a personal email address or anyone's data into this file: it is
  committed to a public repository. Names of secrets and settings only.

Proofy goes public only when every row below is `pass`, or is `fail` / `not verified` with a decision
written next to it.

## 1. Set up production (before the merges)

Each value is generated per environment: dev and prod never share a key, password or token. Generate
values on your own machine and paste them straight into the dashboard; keep a copy of each in a
password manager.

### GitHub environment `prod` secrets

Settings > Environments > `prod` > Environment secrets. `dev` has the same names with dev values.

| Name | Purpose | How to get it | Done |
|---|---|---|---|
| `VERCEL_TOKEN` | CI deploys the app | Vercel > Account settings > Tokens (scoped to the team) | |
| `VERCEL_ORG_ID` | CI deploys the app | Vercel team settings (team id) | |
| `VERCEL_PROJECT_ID` | CI deploys the app | Vercel project settings (project id) | |
| `SUPABASE_ACCESS_TOKEN` | CLI and Management API (config push, migrations, functions, checks) | Supabase > Account > Access tokens | |
| `SUPABASE_DB_PASSWORD` | `supabase db push` | proofy-prod > Project settings > Database (reset to set one) | |
| `SUPABASE_PROJECT_REF` | which project | proofy-prod > Project settings > General (reference id) | |
| `AUTH_SITE_URL` | Auth site URL | `https://proofy.aldrinbasa.online` | |
| `AUTH_SMTP_SENDER` | sign-in email sender | an address on the verified Resend domain | |
| `AUTH_SMTP_PASS` | Resend SMTP password | Resend > API keys (sending access, this domain) | |
| `AUTH_GOOGLE_CLIENT_ID` | Google sign-in | Google Cloud > Credentials > OAuth web client for prod | |
| `AUTH_GOOGLE_SECRET` | Google sign-in | same client | |
| `VAPID_PUBLIC_KEY` | Web Push (push-send) | `npx web-push generate-vapid-keys`, a new pair for prod | |
| `VAPID_PRIVATE_KEY` | Web Push (push-send) | same pair | |
| `VAPID_SUBJECT` | Web Push contact | `mailto:` plus a contact address | |
| `AUTH_CAPTCHA_SECRET` | sign-in captcha (Auth side) | Cloudflare > Turnstile > a prod widget > Secret key | |
| `TURNSTILE_SITE_KEY` | sign-in captcha (CI checks the live app carries it) | same widget > Site key | |
| `BACKUP_PASSPHRASE` | encrypts the daily backups | `openssl rand -base64 48`; lose it and no backup can be read | |

Optional for Daily ops: `SUPABASE_DB_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (derived from the
three `SUPABASE_*` secrets when absent; see [operations](operations.md)). The prod deploy stops
before touching proofy-prod when any of the first 16 names is missing (`BACKUP_PASSPHRASE` is only
reported, because Daily ops may use its own environment).

### GitHub repository settings

| Name | Where | Purpose | Done |
|---|---|---|---|
| `TYPES_PUSH_TOKEN` | repository secret | the types bot (already set; expires yearly) | |
| `ALLOW_ENCRYPTED_BACKUP_ON_PUBLIC_REPO` | repository variable, `true` | keep encrypted backups while the repo is public | |
| `DAILY_OPS_PROD_ENVIRONMENT` | repository variable (optional) | an environment without a required reviewer (e.g. `prod-ops`, holding the prod Supabase secrets and `BACKUP_PASSPHRASE`) so the daily prod run does not wait for an Approve click | |
| `prod` required reviewer | Settings > Environments > `prod` | the Approve click before every prod deploy (keep it) | |

### Vercel project env vars, Production scope

Preview scope holds the same names with the proofy-dev values. These are the only values that reach
the browser, and all of them are public by design.

| Name | Value | Done |
|---|---|---|
| `VITE_SUPABASE_URL` | proofy-prod API URL | |
| `VITE_SUPABASE_ANON_KEY` | proofy-prod anon key | |
| `VITE_VAPID_PUBLIC_KEY` | the prod `VAPID_PUBLIC_KEY` (same value as the GitHub secret) | |
| `VITE_TURNSTILE_SITE_KEY` | the prod `TURNSTILE_SITE_KEY` | |

Check that each one is saved (the dev key once silently was not), then redeploy.

### Outside GitHub and Vercel

| Item | Where | Done |
|---|---|---|
| Resend domain `proofy.aldrinbasa.online` verified (SPF, DKIM) | Resend > Domains | |
| Turnstile prod widget allows the hostname `proofy.aldrinbasa.online` only | Cloudflare > Turnstile | |
| Google OAuth web client for prod: redirect URI `https://<prod ref>.supabase.co/auth/v1/callback`, JavaScript origin the prod URL; consent screen published (In production) | Google Cloud console | |
| Contact inbox `privacy@proofy.aldrinbasa.online` (named on /privacy and /terms) receives mail, e.g. a forwarding rule on the domain; or change `LEGAL_CONTACT_EMAIL` in `src/domain/legal.ts` | domain DNS / mail forwarding | |
| Supabase secrets and Vault | set by CI: VAPID keys copied on deploy; Vault `push_send_secret` and `storage_cleanup_secret` made by the migrations; `push_send_url` and `storage_cleanup_url` written by the deploy | |

## 2. Merge plan

Epics 5, 6 and 7 sit on stacked branches, none on `main`: `epic-5` → `epic-6` (cut from `epic-5`) →
`epic-7` (cut from `epic-6`). Each branch contains the ones before it.

1. **Phone-test Epics 5 and 6 on proofy-dev** (two phones, plus a third account in desktop Chrome for
   the 3-person paths: challenges, votes and freeze votes). The lists are in the Epic 5 and Epic 6
   retrospectives.
2. **Set up the prod VAPID pair** (GitHub `prod` `VAPID_*` and Vercel Production
   `VITE_VAPID_PUBLIC_KEY`).
3. **Merge `epic-6` into `main`** (carries Epic 5). CI runs, then the `prod` deploy waits: open the
   run in Actions and click **Review deployments > Approve**. The deploy pushes the auth config,
   migrations and Edge Functions to proofy-prod, then the app to Vercel Production. Watch the
   "Check the deployed app's VAPID public key (fail)" step.
4. **Finish Epic 7** (7.7 privacy and terms), phone-test it on proofy-dev, and set up the rest of
   section 1 (captcha pair, `BACKUP_PASSPHRASE`, repository variables).
5. **Merge `epic-7` into `main`** and Approve. From this merge on, the prod deploy runs the launch
   preflight (stops before anything is pushed when a secret name is missing) and the launch check.
   Daily ops starts its scheduled prod runs (the workflow only runs schedules from `main`).
6. **Run the launch pass** (sections 4 to 10 below) on the production URL. Go public only after it.

If a prod deploy or the launch pass finds a blocker: the database stays as it is (migrations are
additive, never rolled back); in Vercel > Deployments, promote the previous production deployment
("Instant Rollback") if the app itself is broken; fix forward on the epic branch and merge again.
Record the failure and the fix in the row.

Migrations are additive and backward compatible, so each merge is safe while the older app version
is still open on phones; the outbox and the update toast carry installed apps across.

## 3. The launch check

`scripts/launch/launch-check.mjs`, run by the CI deploy jobs (`.github/workflows/ci.yml`):

- **Preflight** (first step of the deploy): the 16 required GitHub secret names are set. Dev: warning.
  Prod: the job fails before anything reaches proofy-prod.
- **Launch check** (last step, after the app deploy): Vercel env var names for the scope; hosted Auth
  config (site URL, redirect allow-list, sign-in code expiry 900 s, captcha on with Turnstile, Google
  on, custom SMTP set); both Edge Functions deployed and answering 401 without their secret; the tick
  (`private.daily_health()`); the security report (`private.launch_report()`: no public table without
  RLS, nothing anon can read or execute in `public`, both buckets private, the four Vault names set);
  applied migrations equal to `supabase/migrations`; the live bundle scanned for every server-side
  secret value, the project's non-anon Supabase keys, non-anon JWTs, `sb_secret_` keys and private
  key blocks; on prod, the dev app's bundle must not carry prod's VAPID public key; and the launch
  baseline (Storage use vs 1 GiB, Auth emails in 24 h vs 100). Dev: warnings only. Prod: any failed
  check fails the job (after the deploy is live, so it flags rather than blocks).

Read the result in the run's job summary ("Launch check: prod"). On prod a row that could not be
checked ("Not verified", e.g. an expired access token or an API outage) fails the job like a failed
check, except the VAPID cross-check and the baseline, which stay warnings. A `warn` row is never a
pass: record it as `not verified` with a note. Names and counts only; no value is
ever printed. To see the database half by hand, run `select private.launch_report();` in the SQL
editor of the project.

## 4. Config review (production)

| Item | Date | Device or setting | Result | Note |
|---|---|---|---|---|
| Resend sender domain verified (SPF, DKIM) | | Resend > Domains | not verified | |
| Auth SMTP rate limit raised and matching the plan (60 per hour, config.toml `email_sent`) | | prod deploy step "Check the hosted Auth rate limits (fail)" | not verified | 60 per hour caps a burst; it does not keep a day under Resend Free's 100. Daily ops warns at 80 emails in 24 h, and Resend refuses sends past 100 (sign-in codes stop until the next day). Accept, or move to a paid Resend plan before a large launch. |
| Sign-in code expiry `otp_expiry = 900` | | launch check: Sign-in code expiry | not verified | |
| Captcha on with the prod Turnstile keys | | deploy step "Sync the sign-in captcha (fail)" + launch check: Sign-in captcha | not verified | |
| Auth rate limits match `config.toml` | | prod deploy step "Check the hosted Auth rate limits (fail)" | not verified | |
| Site URL and redirect allow-list hold only the prod origin | | launch check: Site URL, Redirect allow-list | not verified | Each deploy's config push writes config.toml's wider list for a few seconds, then the "Set the Auth redirect allow-list" step narrows it; if that step warns, the launch check fails the job. |
| Google OAuth consent screen published, prod redirect URI; branding: home page `https://proofy.aldrinbasa.online`, privacy policy `https://proofy.aldrinbasa.online/privacy`, terms `https://proofy.aldrinbasa.online/terms`, authorized domains `aldrinbasa.online` and `<prod ref>.supabase.co` | | Google Cloud console | not verified | The two pages are rendered by the app (JavaScript); if Google's review says it cannot read them, a static copy is needed. Google names `<ref>.supabase.co` on its screen until a custom domain and brand verification exist (deferred; decide before launch) |
| VAPID keys distinct from dev | | launch check: VAPID keys distinct from dev | not verified | |
| Vault `push_send_secret` and `storage_cleanup_secret` set; both Edge Functions return 401 without them | | launch check: Vault, Edge Functions | not verified | |
| pg_cron tick active, `last_ok_at` fresh | | launch check: Tick | not verified | |
| Last prod Daily ops run green, backup artifact present | | Actions > Daily ops, prod job | not verified | |

## 5. Security spot-check (production)

| Item | Date | Device or setting | Result | Note |
|---|---|---|---|---|
| No `public` table without RLS | | launch check: Every public table has RLS | not verified | |
| No `public` function executable by anon (the app grants none) | | launch check: anon executes no public function | not verified | |
| anon holds no privilege on a `public` table or view | | launch check | not verified | |
| Both buckets (`checkins`, `avatars`) private | | launch check: Storage buckets private | not verified | |
| Applied migrations match the repo | | launch check: Migrations match the repo | not verified | |
| Built bundle holds no service-role key or other secret | | launch check: Live bundle holds no secret | not verified | |

## 6. Device pass (production URL)

Phones: an iPhone on iOS 16.4 or later, and a mid-range Android phone with Chrome.

| Item | Date | Device | Result | Note |
|---|---|---|---|---|
| Install from the install guide, iPhone | | | not verified | |
| Install from the install guide, Android | | | not verified | |
| Sign-in with the 6-digit code inside the installed iOS app | | | not verified | |
| Google sign-in, iPhone | | | not verified | |
| Google sign-in, Android | | | not verified | |
| Camera ready within 2 s of Check in, iPhone (5 timings) | | | not verified | timings: |
| Camera ready within 2 s of Check in, Android (5 timings) | | | not verified | timings: |
| iOS camera re-prompt handled in place | | | not verified | |
| Offline check-in sent late with the label after reconnecting, iPhone | | | not verified | |
| Offline check-in sent late with the label after reconnecting, Android | | | not verified | |
| Invite joined while signed out | | | not verified | |
| Captcha shows and passes on email sign-in | | | not verified | |

## 7. Push pass (production URL, push allowed on both phones)

For each type: the push arrives, the tap opens the right screen with the group focused, it never
shows a photo or caption, and the same item is in the Notifications list.

| Notification | Date | iPhone | Android | Note |
|---|---|---|---|---|
| 19:00 nudge | | not verified | not verified | |
| Reminder | | not verified | not verified | |
| Votes to cast | | not verified | not verified | needs a third account (desktop Chrome) |
| Vote result | | not verified | not verified | |
| Someone passed you | | not verified | not verified | |
| Weekly winner | | not verified | not verified | |
| EU iOS web push (iPhone with an EU region and location) | | not verified | n/a | if no such device: stays "not verified"; the in-app Notifications list is the fallback (NFR21) |

## 8. Accessibility pass

Each screen in light and dark, at 200% text, at 320 px width, with VoiceOver (iPhone), TalkBack
(Android) and a keyboard on desktop. Write `pass`, `fail` or `not verified` per cell; put details in
the note.

| Screen | Date | Light | Dark | 200% text | 320 px | VoiceOver | TalkBack | Keyboard | Note |
|---|---|---|---|---|---|---|---|---|---|
| Today | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Feed | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Board | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Me | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Settings | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Sign-in | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Install guide | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Camera | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Notifications | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Member profile | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |
| Privacy policy and Terms | | not verified | not verified | not verified | not verified | not verified | not verified | not verified | |

## 9. Trademark check for "Proofy" and the legal pages

| Search | Date | Link | Result | Note |
|---|---|---|---|---|
| USPTO (trademark search, classes 9 and 42) | | https://tmsearch.uspto.gov/ | not verified | |
| EUIPO (eSearch plus) | | https://euipo.europa.eu/eSearch/ | not verified | |
| Apple App Store names | | https://www.apple.com/app-store/ | not verified | |
| Google Play Store names | | https://play.google.com/store | not verified | |
| Decision: go or rename | | | not verified | |

### Privacy policy and terms (Story 7.7)

The texts in `src/features/legal/privacy-page.tsx` and `terms-page.tsx` are a draft written from the
app as built, not legal advice. They claim no compliance with any named law and have no
governing-law clause. Review them before going public.

| Item | Date | Reviewer | Result | Note |
|---|---|---|---|---|
| Owner read `/privacy` on the production URL: every statement true (stored data, who sees it, services, retention 90 days / 7 days / 30 days, delete flow) | | | not verified | |
| Owner read `/terms`: rules, minimum age 13, no-prize and liability lines acceptable | | | not verified | |
| Operator identity: the pages name no person or company; decide whether to add one (some places require it) | | | not verified | |
| Legal review (optional; a lawyer for the countries the first users live in) | | | not verified | |
| Contact address receives mail (send a test to it) | | | not verified | |
| "Last updated" date (`LEGAL_LAST_UPDATED` in `src/domain/legal.ts`) set to the date of the final text | | | not verified | |

## 10. Launch baseline

From the prod launch check's summary (Baseline rows) on the launch day.

| Item | Date | Value | Note |
|---|---|---|---|
| Storage use vs ~1 GB (per bucket: objects, size, objects older than 7 days) | | | The orphan scan reads every object older than 7 days each tick; if this count grows into the tens of thousands, move the scan to hourly (deferred work, Story 7.1). |
| Auth emails per day vs 100 (Resend Free) | | | Resend's dashboard is the real count |

## 11. After launch

| Check | When | Date | Result | Note |
|---|---|---|---|---|
| First scheduled Daily ops prod run green, encrypted backup artifact present | the morning after the `epic-7` merge (06:17 UTC) | | not verified | |
| First real push on prod arrives (any type) | first day | | not verified | |
| Captcha on: "Sync the sign-in captcha" step on the prod deploy says it is on, and a sign-in shows the widget | at the merge | | not verified | |
| Backup restore drill: download a prod backup and restore it into a local stack ([operations](operations.md), Restore a backup) | within the first week | | not verified | |
| Storage and email use compared with the baseline | after one week | | not verified | |
