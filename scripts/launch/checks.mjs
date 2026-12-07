// Launch check rules (Story 7.6). Pure functions: launch-check.mjs gathers the inputs (Management
// API, Vercel API, the live bundle) and these turn them into results. No I/O here, so every rule is
// unit-tested in checks.test.mjs.
//
// A result is { area, check, status, note } with status pass | fail | warn | info. `warn` means
// "not verified" or "worth a look"; only `fail` can fail the job (fail mode, prod).
//
// Secret values never appear in a result: notes are built from names only, and the output
// functions also replace any known secret value with [redacted] as a last line of defence.

// GitHub environment secrets (dev and prod) the deploy job needs for a launch-ready environment.
export const REQUIRED_SECRETS = [
  'VERCEL_TOKEN',
  'VERCEL_ORG_ID',
  'VERCEL_PROJECT_ID',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_PASSWORD',
  'SUPABASE_PROJECT_REF',
  'AUTH_SITE_URL',
  'AUTH_SMTP_SENDER',
  'AUTH_SMTP_PASS',
  'AUTH_GOOGLE_CLIENT_ID',
  'AUTH_GOOGLE_SECRET',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
  'AUTH_CAPTCHA_SECRET',
  'TURNSTILE_SITE_KEY',
]

// Server-side secret values that must never reach the browser bundle.
export const BUNDLE_SECRET_NAMES = [
  'VERCEL_TOKEN',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_PASSWORD',
  'AUTH_SMTP_PASS',
  'AUTH_GOOGLE_SECRET',
  'VAPID_PRIVATE_KEY',
  'AUTH_CAPTCHA_SECRET',
  'BACKUP_PASSPHRASE',
]

// Vercel env vars the build needs (Preview scope = dev, Production scope = prod).
export const VERCEL_ENV_NAMES = [
  'VITE_SUPABASE_URL',
  'VITE_SUPABASE_ANON_KEY',
  'VITE_VAPID_PUBLIC_KEY',
  'VITE_TURNSTILE_SITE_KEY',
]

export const EDGE_FUNCTIONS = ['push-send', 'storage-cleanup']
export const VAULT_NAMES = [
  'push_send_secret',
  'push_send_url',
  'storage_cleanup_secret',
  'storage_cleanup_url',
]
export const BUCKETS = ['avatars', 'checkins']
export const OTP_EXPIRY_SECONDS = 900
export const STORAGE_CAP_BYTES = 1024 ** 3
export const EMAILS_PER_DAY = 100
export const NEAR_CAP = 0.8
// Shorter values could match minified code by chance; they are reported as not scanned.
export const MIN_SCAN_LENGTH = 12

const result = (area, check, status, note = '') => ({ area, check, status, note })

export function isSet(value) {
  return typeof value === 'string' && value.trim() !== ''
}

export function vercelTarget(env) {
  return env === 'prod' ? 'production' : 'preview'
}

export function evaluateSecrets(env) {
  const missing = REQUIRED_SECRETS.filter((name) => !isSet(env[name]))
  const out = [
    missing.length === 0
      ? result(
          'Secrets',
          `GitHub environment secrets (${REQUIRED_SECRETS.length})`,
          'pass',
          'All set.',
        )
      : result(
          'Secrets',
          `GitHub environment secrets (${REQUIRED_SECRETS.length})`,
          'fail',
          `Missing: ${missing.join(', ')}.`,
        ),
  ]
  out.push(
    isSet(env.BACKUP_PASSPHRASE)
      ? result('Secrets', 'BACKUP_PASSPHRASE', 'info', 'Set in this environment.')
      : result(
          'Secrets',
          'BACKUP_PASSPHRASE',
          'info',
          'Not in this environment (fine when Daily ops uses its own environment; check its run).',
        ),
  )
  return out
}

// envs: [{ key, target: [...] }] from the Vercel API, or null when unreadable.
export function evaluateVercelEnv(envs, target) {
  const check = `Vercel env vars (${target})`
  if (!Array.isArray(envs))
    return [result('Vercel', check, 'warn', 'Not verified: could not read the Vercel project env.')]
  const present = new Set(
    envs
      .filter((e) => (Array.isArray(e.target) ? e.target.includes(target) : e.target === target))
      .map((e) => e.key),
  )
  const missing = VERCEL_ENV_NAMES.filter((name) => !present.has(name))
  return [
    missing.length === 0
      ? result('Vercel', check, 'pass', `${VERCEL_ENV_NAMES.join(', ')} set.`)
      : result('Vercel', check, 'fail', `Missing: ${missing.join(', ')}.`),
  ]
}

export function originOf(url) {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

// cfg: picked fields of GET /v1/projects/{ref}/config/auth, or null when unreadable.
export function evaluateAuth(cfg, { site, env, authSiteUrl }) {
  if (!cfg)
    return [
      result('Auth', 'Auth config', 'warn', 'Not verified: could not read the hosted Auth config.'),
    ]
  const origin = originOf(site)
  const out = []
  const hostedSite = originOf(cfg.site_url ?? '')
  const secretSite = originOf(authSiteUrl ?? '')
  out.push(
    hostedSite === origin && (secretSite === '' || secretSite === origin)
      ? result('Auth', 'Site URL', 'pass', origin)
      : result(
          'Auth',
          'Site URL',
          'fail',
          `Hosted site URL is ${hostedSite || 'unset'}; expected ${origin}${secretSite && secretSite !== origin ? ` (AUTH_SITE_URL secret is ${secretSite})` : ''}.`,
        ),
  )
  const entries = String(cfg.uri_allow_list ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
  const outside = entries.filter((e) => e !== origin && !e.startsWith(`${origin}/`))
  if (env === 'prod') {
    // The list must also cover the app's deep links (e.g. /signin?next=…), or Auth falls back to
    // the site URL and the email link breaks: an empty list or a bare origin fails too.
    const covering = entries.includes(`${origin}/**`)
    out.push(
      outside.length === 0 && covering
        ? result(
            'Auth',
            'Redirect allow-list',
            'pass',
            `Only ${origin} (${entries.length} entries).`,
          )
        : result(
            'Auth',
            'Redirect allow-list',
            'fail',
            outside.length
              ? `Entries outside ${origin}: ${outside.join(', ')}.`
              : `No ${origin}/** entry (${entries.length} entries); deep links fall back to the site URL.`,
          ),
    )
  } else {
    out.push(
      result(
        'Auth',
        'Redirect allow-list',
        'info',
        `${entries.length} entries (dev: localhost and the dev origin).`,
      ),
    )
  }
  out.push(
    Number(cfg.mailer_otp_exp) === OTP_EXPIRY_SECONDS
      ? result('Auth', 'Sign-in code expiry', 'pass', `${OTP_EXPIRY_SECONDS} s`)
      : result(
          'Auth',
          'Sign-in code expiry',
          'fail',
          `Hosted ${cfg.mailer_otp_exp ?? 'unset'} s; expected ${OTP_EXPIRY_SECONDS}.`,
        ),
  )
  out.push(
    cfg.security_captcha_enabled === true && cfg.security_captcha_provider === 'turnstile'
      ? result('Auth', 'Sign-in captcha', 'pass', 'On (Turnstile).')
      : result(
          'Auth',
          'Sign-in captcha',
          'fail',
          `Captcha is ${cfg.security_captcha_enabled === true ? `on with provider ${cfg.security_captcha_provider ?? 'unset'}` : 'off'}; see the "Sync the sign-in captcha" step.`,
        ),
  )
  out.push(
    cfg.external_google_enabled === true
      ? result('Auth', 'Google sign-in', 'pass', 'On.')
      : result('Auth', 'Google sign-in', 'fail', 'Off on the hosted project.'),
  )
  out.push(
    isSet(cfg.smtp_host) && isSet(cfg.smtp_admin_email)
      ? result('Auth', 'Custom SMTP (Resend)', 'pass', `Host ${cfg.smtp_host}.`)
      : result('Auth', 'Custom SMTP (Resend)', 'fail', 'Custom SMTP host or sender not set.'),
  )
  out.push(
    result(
      'Auth',
      'Auth rate limits',
      'info',
      `Email ${cfg.rate_limit_email_sent ?? 'unset'}/h; compared with config.toml by the "Check the hosted Auth rate limits" step.`,
    ),
  )
  return out
}

// list: [{ slug, status }] from GET /v1/projects/{ref}/functions, or null.
// probes: { slug: HTTP status of a POST without the secret header, or null when unreachable }.
export function evaluateFunctions(list, probes) {
  const out = []
  if (!Array.isArray(list)) {
    out.push(
      result(
        'Functions',
        'Edge Functions deployed',
        'warn',
        'Not verified: could not list the functions.',
      ),
    )
  } else {
    const active = new Set(list.filter((f) => f.status === 'ACTIVE').map((f) => f.slug))
    const missing = EDGE_FUNCTIONS.filter((slug) => !active.has(slug))
    out.push(
      missing.length === 0
        ? result(
            'Functions',
            'Edge Functions deployed',
            'pass',
            `${EDGE_FUNCTIONS.join(', ')} active.`,
          )
        : result(
            'Functions',
            'Edge Functions deployed',
            'fail',
            `Not active: ${missing.join(', ')}.`,
          ),
    )
  }
  for (const slug of EDGE_FUNCTIONS) {
    const status = probes?.[slug]
    const check = `${slug} refuses a call without its secret`
    if (status == null) out.push(result('Functions', check, 'warn', 'Not verified: no answer.'))
    else if (status === 401) out.push(result('Functions', check, 'pass', '401'))
    else out.push(result('Functions', check, 'fail', `Answered ${status}, expected 401.`))
  }
  return out
}

// health: private.daily_health() jsonb, or null.
export function evaluateHealth(health) {
  if (!health)
    return [
      result('Database', 'Tick', 'warn', 'Not verified: could not run private.daily_health().'),
    ]
  const failures = Array.isArray(health.failures) ? health.failures : []
  return [
    failures.length === 0
      ? result(
          'Database',
          'Tick',
          'pass',
          `Job ${health.tick_job}; last clean run ${health.last_ok_at}.`,
        )
      : result('Database', 'Tick', 'fail', failures.join(' ')),
  ]
}

const list = (items) => (Array.isArray(items) ? items : [])

// report: private.launch_report() jsonb, or null.
export function evaluateReport(report) {
  if (!report)
    return [
      result(
        'Security',
        'Launch report',
        'warn',
        'Not verified: could not run private.launch_report().',
      ),
    ]
  const out = []
  const noRls = list(report.tables_without_rls)
  out.push(
    noRls.length === 0
      ? result('Security', 'Every public table has RLS', 'pass')
      : result('Security', 'Every public table has RLS', 'fail', `RLS off: ${noRls.join(', ')}.`),
  )
  const relations = list(report.anon_relations)
  out.push(
    relations.length === 0
      ? result('Security', 'anon reads no public table or view', 'pass')
      : result(
          'Security',
          'anon reads no public table or view',
          'fail',
          `anon has privileges on: ${relations.join(', ')}.`,
        ),
  )
  const fns = list(report.anon_functions)
  out.push(
    fns.length === 0
      ? result(
          'Security',
          'anon executes no public function',
          'pass',
          'Every client RPC is authenticated-only.',
        )
      : result(
          'Security',
          'anon executes no public function',
          'fail',
          `anon can execute: ${fns.join(', ')}.`,
        ),
  )
  const buckets = list(report.buckets)
  const publicOnes = buckets.filter((b) => b.public === true).map((b) => b.id)
  const absent = BUCKETS.filter((id) => !buckets.some((b) => b.id === id))
  out.push(
    publicOnes.length === 0 && absent.length === 0
      ? result('Security', 'Storage buckets private', 'pass', `${BUCKETS.join(', ')} private.`)
      : result(
          'Security',
          'Storage buckets private',
          'fail',
          [
            publicOnes.length ? `Public: ${publicOnes.join(', ')}.` : '',
            absent.length ? `Missing: ${absent.join(', ')}.` : '',
          ]
            .filter(Boolean)
            .join(' '),
        ),
  )
  const vault = report.vault ?? {}
  const unset = VAULT_NAMES.filter((name) => vault[name] !== true)
  out.push(
    unset.length === 0
      ? result('Database', 'Vault secrets and URLs', 'pass', `${VAULT_NAMES.join(', ')} set.`)
      : result('Database', 'Vault secrets and URLs', 'fail', `Not set: ${unset.join(', ')}.`),
  )
  return out
}

// Versions from supabase/migrations file names (`<version>_<name>.sql`).
export function migrationVersions(fileNames) {
  return fileNames
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .map((f) => f.slice(0, f.indexOf('_')))
    .sort()
}

// applied: versions from the report (null when the history table was not readable).
export function evaluateMigrations(applied, repo) {
  if (!Array.isArray(applied))
    return [
      result(
        'Database',
        'Migrations match the repo',
        'warn',
        'Not verified: no migration history.',
      ),
    ]
  const appliedSet = new Set(applied)
  const repoSet = new Set(repo)
  const pending = repo.filter((v) => !appliedSet.has(v))
  const extra = applied.filter((v) => !repoSet.has(v))
  if (pending.length === 0 && extra.length === 0) {
    return [result('Database', 'Migrations match the repo', 'pass', `${repo.length} applied.`)]
  }
  const parts = []
  if (pending.length) parts.push(`not applied: ${pending.join(', ')}`)
  if (extra.length) parts.push(`applied but not in the repo: ${extra.join(', ')}`)
  return [result('Database', 'Migrations match the repo', 'fail', `${parts.join('; ')}.`)]
}

// Absolute URLs of the JS assets in the service worker's precache list (as check-vapid-key.sh).
export function precacheScripts(swText, base) {
  const root = base.replace(/\/+$/, '')
  const urls = new Set()
  for (const match of swText.matchAll(/"?url"?:"([^"]+\.js)"/g)) {
    const asset = match[1]
    if (/^https?:\/\//.test(asset)) urls.add(asset)
    else if (asset.startsWith('/')) urls.add(`${root}${asset}`)
    else urls.add(`${root}/${asset}`)
  }
  return [...urls].sort()
}

function base64UrlDecode(part) {
  const padded = part.replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(padded, 'base64').toString('utf8')
}

// The `role` claim of a JWT-shaped string, or null when it is not a readable JWT.
export function jwtRole(token) {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(base64UrlDecode(parts[1]))
    return typeof payload?.role === 'string' ? payload.role : null
  } catch {
    return null
  }
}

const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
const SECRET_KEY_PATTERN = /sb_secret_[A-Za-z0-9_-]{8,}/
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/

// assets: [{ name, text }] of the live bundle, or null when unreadable.
// secrets: [{ name, value }] (env secrets and the project's non-anon Supabase keys).
// missed: assets listed by the service worker that could not be downloaded.
export function scanBundle(assets, secrets, missed = 0) {
  const check = 'Live bundle holds no secret'
  if (!Array.isArray(assets) || assets.length === 0) {
    return [result('Bundle', check, 'warn', 'Not verified: could not read the live bundle.')]
  }
  const findings = []
  const short = []
  let scanned = 0
  for (const { name, value } of secrets) {
    if (!isSet(value)) continue
    const v = value.trim()
    if (v.length < MIN_SCAN_LENGTH) {
      short.push(name)
      continue
    }
    scanned += 1
    for (const asset of assets) {
      if (asset.text.includes(v)) findings.push(`${name} in ${asset.name}`)
    }
  }
  for (const asset of assets) {
    for (const match of asset.text.matchAll(JWT_PATTERN)) {
      const role = jwtRole(match[0])
      if (role && role !== 'anon') findings.push(`a JWT with role ${role} in ${asset.name}`)
    }
    if (SECRET_KEY_PATTERN.test(asset.text)) findings.push(`an sb_secret_ key in ${asset.name}`)
    if (PRIVATE_KEY_PATTERN.test(asset.text)) findings.push(`a private key block in ${asset.name}`)
  }
  const out = [
    findings.length === 0
      ? result(
          'Bundle',
          check,
          'pass',
          `${assets.length} files (sw.js, index.html, JS); ${scanned} secret values and the key patterns checked.`,
        )
      : result('Bundle', check, 'fail', `Found ${[...new Set(findings)].join('; ')}.`),
  ]
  if (missed > 0) {
    out.push(
      result(
        'Bundle',
        'Every bundle file read',
        'warn',
        `Not verified: ${missed} file(s) could not be downloaded.`,
      ),
    )
  }
  if (short.length) {
    out.push(
      result(
        'Bundle',
        'Short secrets not scanned',
        'warn',
        `Under ${MIN_SCAN_LENGTH} characters: ${short.join(', ')}.`,
      ),
    )
  }
  return out
}

// otherAssets: the other environment's live bundle (prod checks dev), or null when unreadable.
export function evaluateVapidDistinct(otherAssets, publicKey) {
  const check = 'VAPID keys distinct from dev'
  const key = (publicKey ?? '').trim()
  if (!key)
    return [result('Push', check, 'warn', 'Not verified: no VAPID_PUBLIC_KEY in this environment.')]
  if (!Array.isArray(otherAssets) || otherAssets.length === 0) {
    return [result('Push', check, 'warn', 'Not verified: could not read the dev bundle.')]
  }
  return otherAssets.some((a) => a.text.includes(key))
    ? [
        result(
          'Push',
          check,
          'fail',
          'The dev app carries this public key: dev and prod share a VAPID pair. Generate a prod pair.',
        ),
      ]
    : [result('Push', check, 'pass', 'The dev app carries a different key.')]
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GiB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${n} B`
}

// The launch baseline: Storage use vs ~1 GB and Auth emails vs Resend's 100 per day.
export function baseline(report, health) {
  const out = []
  if (report?.storage && typeof report.storage === 'object') {
    const buckets = Object.entries(report.storage)
    const total = buckets.reduce((sum, [, s]) => sum + (Number(s.bytes) || 0), 0)
    const share = total / STORAGE_CAP_BYTES
    const detail = buckets
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([id, s]) =>
          `${id} ${s.objects} objects, ${formatBytes(s.bytes)} (${s.objects_older_7d} older than 7 days)`,
      )
      .join('; ')
    out.push(
      result(
        'Baseline',
        'Storage use',
        share >= NEAR_CAP ? 'warn' : 'info',
        `${formatBytes(total)} of 1 GiB (${(share * 100).toFixed(1)}%)${detail ? `: ${detail}` : ''}.`,
      ),
    )
  } else {
    out.push(result('Baseline', 'Storage use', 'warn', 'Not verified: no report.'))
  }
  const emails = health?.auth_emails_24h
  if (typeof emails === 'number') {
    out.push(
      result(
        'Baseline',
        'Auth emails, last 24 h',
        emails >= EMAILS_PER_DAY * NEAR_CAP ? 'warn' : 'info',
        `${emails} of ${EMAILS_PER_DAY} per day (Resend Free; Resend's dashboard is the real count).`,
      ),
    )
  } else {
    out.push(
      result('Baseline', 'Auth emails, last 24 h', 'warn', 'Not verified: count unreadable.'),
    )
  }
  return out
}

// Replaces every known secret value (12+ characters or not) with [redacted].
export function redact(text, secretValues) {
  let out = String(text)
  for (const value of secretValues) {
    const v = typeof value === 'string' ? value.trim() : ''
    if (v.length >= 4) out = out.split(v).join('[redacted]')
  }
  return out
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

export function renderSummary(results, { env, mode, site }, secretValues = []) {
  const counts = ['pass', 'fail', 'warn', 'info']
    .map((s) => `${results.filter((r) => r.status === s).length} ${s}`)
    .join(', ')
  const lines = [
    `### Launch check: ${env}${site ? ` (${site})` : ''}`,
    '',
    `Mode ${mode}: ${counts}. See docs/launch-checklist.md.`,
    '',
    '| Area | Check | Result | Note |',
    '|---|---|---|---|',
    ...results.map((r) => `| ${cell(r.area)} | ${cell(r.check)} | ${r.status} | ${cell(r.note)} |`),
    '',
  ]
  return redact(lines.join('\n'), secretValues)
}

// GitHub annotations: fails are errors in fail mode and warnings in warn mode; warns are warnings.
export function annotations(results, mode, secretValues = []) {
  return results
    .filter((r) => r.status === 'fail' || r.status === 'warn')
    .map((r) => {
      const level =
        mode === 'fail' && (r.status === 'fail' || unverifiedCore(r)) ? 'error' : 'warning'
      return redact(
        `::${level}::Launch check, ${r.check}: ${r.note}`.replace(/\r?\n/g, ' '),
        secretValues,
      )
    })
}

// Areas whose "not verified" fails a fail-mode run: an expired token or an API outage must not
// turn the prod gate green without checking anything. Push (the dev bundle) and Baseline stay
// warnings.
export const CORE_AREAS = ['Vercel', 'Auth', 'Functions', 'Database', 'Security', 'Bundle']

export function unverifiedCore(r) {
  return r.status === 'warn' && CORE_AREAS.includes(r.area) && r.note.startsWith('Not verified')
}

export function exitCode(results, mode) {
  return mode === 'fail' && results.some((r) => r.status === 'fail' || unverifiedCore(r)) ? 1 : 0
}
