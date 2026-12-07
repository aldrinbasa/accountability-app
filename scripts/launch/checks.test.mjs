// @vitest-environment node
// Launch check rules (Story 7.6): every row of the spec's I/O matrix, and no secret value in any output.
import { describe, expect, it } from 'vitest'
import {
  BUNDLE_SECRET_NAMES,
  REQUIRED_SECRETS,
  VERCEL_ENV_NAMES,
  annotations,
  baseline,
  evaluateAuth,
  evaluateFunctions,
  evaluateHealth,
  evaluateMigrations,
  evaluateReport,
  evaluateSecrets,
  evaluateVapidDistinct,
  evaluateVercelEnv,
  exitCode,
  jwtRole,
  migrationVersions,
  precacheScripts,
  redact,
  renderSummary,
  scanBundle,
} from './checks.mjs'

const PROD = 'https://proofy.aldrinbasa.online'
const fullEnv = () =>
  Object.fromEntries(REQUIRED_SECRETS.map((n) => [n, `value-of-${n}-0123456789`]))

const goodAuth = {
  site_url: PROD,
  uri_allow_list: `${PROD}/**`,
  mailer_otp_exp: 900,
  security_captcha_enabled: true,
  security_captcha_provider: 'turnstile',
  external_google_enabled: true,
  smtp_host: 'smtp.resend.com',
  smtp_admin_email: 'sender@example.invalid',
  rate_limit_email_sent: 60,
}

const goodReport = {
  tables_without_rls: [],
  anon_relations: [],
  anon_functions: [],
  buckets: [
    { id: 'avatars', public: false },
    { id: 'checkins', public: false },
  ],
  vault: {
    push_send_secret: true,
    push_send_url: true,
    storage_cleanup_secret: true,
    storage_cleanup_url: true,
  },
  migrations: ['20261116000000', '20270107000000'],
  storage: {
    checkins: { objects: 10, bytes: 2 * 1024 ** 2, objects_older_7d: 4 },
    avatars: { objects: 2, bytes: 1024, objects_older_7d: 0 },
  },
}

const goodHealth = {
  tick_job: 'active',
  last_ok_at: '2027-01-01T00:00:00Z',
  failures: [],
  auth_emails_24h: 3,
}

const statuses = (results) => results.map((r) => r.status)
const only = (results, check) => results.find((r) => r.check === check)

const jwt = (payload) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`

describe('secrets preflight', () => {
  it('passes when every required name is set', () => {
    const r = evaluateSecrets(fullEnv())
    expect(r[0].status).toBe('pass')
    expect(exitCode(r, 'fail')).toBe(0)
  })

  it('fails naming a missing secret, never its value', () => {
    const env = fullEnv()
    env.VAPID_PRIVATE_KEY = '  '
    const r = evaluateSecrets(env)
    expect(r[0]).toMatchObject({ status: 'fail', note: 'Missing: VAPID_PRIVATE_KEY.' })
    expect(exitCode(r, 'fail')).toBe(1)
    expect(exitCode(r, 'warn')).toBe(0)
    expect(annotations(r, 'fail')[0]).toMatch(/^::error::/)
    expect(annotations(r, 'warn')[0]).toMatch(/^::warning::/)
  })

  it('reports BACKUP_PASSPHRASE as info only', () => {
    const r = evaluateSecrets(fullEnv())
    expect(only(r, 'BACKUP_PASSPHRASE').status).toBe('info')
  })
})

describe('Vercel env names', () => {
  it('passes when every name targets the scope', () => {
    const envs = VERCEL_ENV_NAMES.map((key) => ({ key, target: ['production'] }))
    expect(statuses(evaluateVercelEnv(envs, 'production'))).toEqual(['pass'])
  })

  it('fails on a name missing from the scope', () => {
    const envs = VERCEL_ENV_NAMES.map((key) => ({
      key,
      target: key === 'VITE_TURNSTILE_SITE_KEY' ? ['preview'] : ['production'],
    }))
    expect(evaluateVercelEnv(envs, 'production')[0]).toMatchObject({
      status: 'fail',
      note: 'Missing: VITE_TURNSTILE_SITE_KEY.',
    })
  })

  it('is not verified when unreadable', () => {
    expect(statuses(evaluateVercelEnv(null, 'preview'))).toEqual(['warn'])
  })
})

describe('hosted Auth config', () => {
  it('passes a launch-ready prod config', () => {
    const r = evaluateAuth(goodAuth, { site: PROD, env: 'prod', authSiteUrl: PROD })
    expect(r.filter((x) => x.status !== 'pass' && x.status !== 'info')).toEqual([])
  })

  it('fails prod redirect entries outside the prod origin', () => {
    const cfg = {
      ...goodAuth,
      uri_allow_list: `${PROD}/**,http://localhost:5173/**,https://proofy-dev.vercel.app/**`,
    }
    const r = only(evaluateAuth(cfg, { site: PROD, env: 'prod' }), 'Redirect allow-list')
    expect(r.status).toBe('fail')
    expect(r.note).toContain('http://localhost:5173/**')
    expect(r.note).not.toContain(`${PROD}/**,`)
  })

  it('treats an origin look-alike as outside', () => {
    const cfg = { ...goodAuth, uri_allow_list: `${PROD}.evil.example/**` }
    expect(only(evaluateAuth(cfg, { site: PROD, env: 'prod' }), 'Redirect allow-list').status).toBe(
      'fail',
    )
  })

  it('only reports the redirect list on dev', () => {
    const cfg = {
      ...goodAuth,
      site_url: 'https://proofy-dev.vercel.app',
      uri_allow_list: 'http://localhost:5173/**',
    }
    const r = evaluateAuth(cfg, { site: 'https://proofy-dev.vercel.app', env: 'dev' })
    expect(only(r, 'Redirect allow-list').status).toBe('info')
  })

  it('fails a wrong site URL, OTP expiry, captcha off, Google off and no SMTP', () => {
    const cfg = {
      ...goodAuth,
      site_url: 'http://127.0.0.1:5173',
      mailer_otp_exp: 3600,
      security_captcha_enabled: false,
      external_google_enabled: false,
      smtp_host: '',
    }
    const r = evaluateAuth(cfg, { site: PROD, env: 'prod' })
    for (const check of [
      'Site URL',
      'Sign-in code expiry',
      'Sign-in captcha',
      'Google sign-in',
      'Custom SMTP (Resend)',
    ]) {
      expect(only(r, check).status).toBe('fail')
    }
  })

  it('fails when the AUTH_SITE_URL secret points elsewhere', () => {
    const r = evaluateAuth(goodAuth, {
      site: PROD,
      env: 'prod',
      authSiteUrl: 'https://proofy-dev.vercel.app',
    })
    expect(only(r, 'Site URL').status).toBe('fail')
  })

  it('is not verified when unreadable', () => {
    expect(statuses(evaluateAuth(null, { site: PROD, env: 'prod' }))).toEqual(['warn'])
  })
})

describe('Edge Functions', () => {
  const list = [
    { slug: 'push-send', status: 'ACTIVE' },
    { slug: 'storage-cleanup', status: 'ACTIVE' },
  ]

  it('passes when both are active and refuse a call without the secret', () => {
    expect(statuses(evaluateFunctions(list, { 'push-send': 401, 'storage-cleanup': 401 }))).toEqual(
      ['pass', 'pass', 'pass'],
    )
  })

  it('fails a function that answers without its secret or is not deployed', () => {
    const r = evaluateFunctions([list[0]], { 'push-send': 200, 'storage-cleanup': 401 })
    expect(statuses(r)).toEqual(['fail', 'fail', 'pass'])
  })

  it('is not verified without an answer', () => {
    expect(statuses(evaluateFunctions(null, { 'push-send': null }))).toEqual([
      'warn',
      'warn',
      'warn',
    ])
  })
})

describe('tick and security report', () => {
  it('passes a clean report and a fresh tick', () => {
    expect(
      statuses([...evaluateHealth(goodHealth), ...evaluateReport(goodReport)]).every(
        (s) => s === 'pass',
      ),
    ).toBe(true)
  })

  it('fails a stale tick with the report text', () => {
    const r = evaluateHealth({
      ...goodHealth,
      failures: ['The tick has not finished cleanly for 12 minutes.'],
    })
    expect(r[0]).toMatchObject({
      status: 'fail',
      note: 'The tick has not finished cleanly for 12 minutes.',
    })
  })

  it('names a table without RLS, an anon function, a public bucket and an unset Vault name', () => {
    const r = evaluateReport({
      ...goodReport,
      tables_without_rls: ['leaky'],
      anon_relations: ['leaky_view'],
      anon_functions: ['public.leaky_fn()'],
      buckets: [{ id: 'checkins', public: true }],
      vault: { ...goodReport.vault, storage_cleanup_url: false },
    })
    expect(statuses(r)).toEqual(['fail', 'fail', 'fail', 'fail', 'fail'])
    expect(r.map((x) => x.note).join(' ')).toMatch(
      /leaky.*leaky_view.*public\.leaky_fn\(\).*Public: checkins.*Missing: avatars.*storage_cleanup_url/,
    )
  })

  it('is not verified without a report', () => {
    expect(statuses(evaluateReport(null))).toEqual(['warn'])
    expect(statuses(evaluateHealth(null))).toEqual(['warn'])
  })
})

describe('migrations', () => {
  const repo = migrationVersions([
    '20261116000000_security_baseline.sql',
    '20270107000000_launch_report.sql',
    'README.md',
  ])

  it('reads versions from file names', () => {
    expect(repo).toEqual(['20261116000000', '20270107000000'])
  })

  it('passes when applied matches the repo', () => {
    expect(statuses(evaluateMigrations(['20261116000000', '20270107000000'], repo))).toEqual([
      'pass',
    ])
  })

  it('fails listing pending and extra versions', () => {
    const r = evaluateMigrations(['20261116000000', '20990101000000'], repo)
    expect(r[0].status).toBe('fail')
    expect(r[0].note).toBe(
      'not applied: 20270107000000; applied but not in the repo: 20990101000000.',
    )
  })

  it('is not verified without a history', () => {
    expect(statuses(evaluateMigrations(null, repo))).toEqual(['warn'])
  })
})

describe('live bundle scan', () => {
  const env = fullEnv()
  const secrets = BUNDLE_SECRET_NAMES.map((name) => ({ name, value: env[name] }))
  const clean = [{ name: 'assets/index-abc.js', text: `const k="${jwt({ role: 'anon' })}";` }]

  it('lists precached JS assets as absolute URLs', () => {
    const sw =
      'e([{"revision":null,"url":"assets/index-abc.js"},{url:"/assets/b.js"},{"url":"index.html"}])'
    expect(precacheScripts(sw, `${PROD}/`)).toEqual([
      `${PROD}/assets/b.js`,
      `${PROD}/assets/index-abc.js`,
    ])
  })

  it('passes a bundle holding only the anon key', () => {
    expect(statuses(scanBundle(clean, secrets))).toEqual(['pass'])
  })

  it('finds an env secret by name, never printing the value', () => {
    const leaked = [{ name: 'assets/x.js', text: `a="${env.AUTH_SMTP_PASS}"` }]
    const r = scanBundle(leaked, secrets)
    expect(r[0]).toMatchObject({ status: 'fail', note: 'Found AUTH_SMTP_PASS in assets/x.js.' })
    expect(JSON.stringify(r)).not.toContain(env.AUTH_SMTP_PASS)
  })

  it('finds a non-anon Supabase key, a service_role JWT, an sb_secret_ key and a private key block', () => {
    const serviceJwt = jwt({ role: 'service_role' })
    const assets = [
      { name: 'a.js', text: `x="${serviceJwt}"` },
      { name: 'b.js', text: 'y="sb_secret_abcdefghijkl"' },
      { name: 'c.js', text: '-----BEGIN PRIVATE KEY-----' },
    ]
    const r = scanBundle(assets, [
      ...secrets,
      { name: 'Supabase key "service_role"', value: serviceJwt },
    ])
    expect(r[0].status).toBe('fail')
    expect(r[0].note).toContain('Supabase key "service_role" in a.js')
    expect(r[0].note).toContain('a JWT with role service_role in a.js')
    expect(r[0].note).toContain('an sb_secret_ key in b.js')
    expect(r[0].note).toContain('a private key block in c.js')
    expect(r[0].note).not.toContain(serviceJwt)
  })

  it('warns that short secrets are not scanned', () => {
    const r = scanBundle(clean, [{ name: 'SUPABASE_DB_PASSWORD', value: 'short' }])
    expect(statuses(r)).toEqual(['pass', 'warn'])
    expect(r[1].note).toContain('SUPABASE_DB_PASSWORD')
  })

  it('is not verified when the site cannot be read', () => {
    expect(statuses(scanBundle(null, secrets))).toEqual(['warn'])
    expect(statuses(scanBundle([], secrets))).toEqual(['warn'])
  })

  it('reads the role of a JWT and ignores junk', () => {
    expect(jwtRole(jwt({ role: 'anon' }))).toBe('anon')
    expect(jwtRole('eyJx.eyJy.z')).toBeNull()
  })
})

describe('VAPID pair distinct from dev', () => {
  const key = 'BPublicKeyOfThisEnvironment0123456789'

  it('fails when the dev bundle carries the prod public key', () => {
    expect(statuses(evaluateVapidDistinct([{ name: 'a.js', text: `k="${key}"` }], key))).toEqual([
      'fail',
    ])
  })

  it('passes when the dev bundle carries another key', () => {
    expect(statuses(evaluateVapidDistinct([{ name: 'a.js', text: 'k="BOther"' }], key))).toEqual([
      'pass',
    ])
  })

  it('is not verified without a key or a dev bundle', () => {
    expect(statuses(evaluateVapidDistinct(null, key))).toEqual(['warn'])
    expect(statuses(evaluateVapidDistinct([{ name: 'a.js', text: '' }], ''))).toEqual(['warn'])
  })
})

describe('launch baseline', () => {
  it('records Storage use and the email count as info', () => {
    const r = baseline(goodReport, goodHealth)
    expect(statuses(r)).toEqual(['info', 'info'])
    expect(r[0].note).toMatch(
      /^2\.0 MiB of 1 GiB \(0\.2%\): avatars 2 objects, 1\.0 KiB \(0 older than 7 days\); checkins 10 objects/,
    )
    expect(r[1].note).toMatch(/^3 of 100 per day/)
  })

  it('warns at 80% of the Storage cap or 80 emails', () => {
    const report = {
      ...goodReport,
      storage: { checkins: { objects: 1, bytes: 0.85 * 1024 ** 3, objects_older_7d: 0 } },
    }
    expect(statuses(baseline(report, { ...goodHealth, auth_emails_24h: 80 }))).toEqual([
      'warn',
      'warn',
    ])
  })

  it('is not verified without data', () => {
    expect(statuses(baseline(null, { auth_emails_24h: null }))).toEqual(['warn', 'warn'])
  })
})

describe('output', () => {
  it('renders a table and redacts any secret value that slipped into a note', () => {
    const secret = 'super-secret-value-123'
    const results = [{ area: 'X', check: 'Y | Z', status: 'fail', note: `oops ${secret}` }]
    const md = renderSummary(results, { env: 'prod', mode: 'fail', site: PROD }, [secret])
    expect(md).toContain('| X | Y \\| Z | fail | oops [redacted] |')
    expect(md).toContain('1 fail')
    expect(annotations(results, 'fail', [secret])).toEqual([
      '::error::Launch check, Y | Z: oops [redacted]',
    ])
    expect(redact(`a${secret}b`, [` ${secret}\n`])).toBe('a[redacted]b')
  })

  it('exits 1 only in fail mode with a failed check; warnings never fail', () => {
    const warnOnly = [{ area: 'A', check: 'B', status: 'warn', note: '' }]
    expect(exitCode(warnOnly, 'fail')).toBe(0)
    expect(exitCode([{ area: 'A', check: 'B', status: 'fail', note: '' }], 'warn')).toBe(0)
  })
})

describe('review fixes', () => {
  it('fails a prod redirect list that is empty or lacks the origin/** entry', () => {
    for (const list of ['', PROD]) {
      const r = only(
        evaluateAuth({ ...goodAuth, uri_allow_list: list }, { site: PROD, env: 'prod' }),
        'Redirect allow-list',
      )
      expect(r.status).toBe('fail')
      expect(r.note).toContain(`No ${PROD}/** entry`)
    }
  })

  it('fails a fail-mode run when a core check could not be verified, but not for Push or Baseline', () => {
    expect(exitCode(evaluateReport(null), 'fail')).toBe(1)
    expect(exitCode(evaluateAuth(null, { site: PROD, env: 'prod' }), 'fail')).toBe(1)
    expect(exitCode(scanBundle(null, []), 'fail')).toBe(1)
    expect(annotations(evaluateReport(null), 'fail')[0]).toMatch(/^::error::/)
    expect(exitCode(evaluateReport(null), 'warn')).toBe(0)
    expect(exitCode(evaluateVapidDistinct(null, 'BKey'), 'fail')).toBe(0)
    expect(exitCode(baseline(null, null), 'fail')).toBe(0)
  })

  it('reports bundle files that could not be downloaded', () => {
    const r = scanBundle([{ name: 'sw.js', text: 'x' }], [], 2)
    expect(statuses(r)).toEqual(['pass', 'warn'])
    expect(r[1].note).toBe('Not verified: 2 file(s) could not be downloaded.')
    expect(exitCode(r, 'fail')).toBe(1)
  })

  it('fails a function that keeps answering 5xx', () => {
    const r = evaluateFunctions(
      [
        { slug: 'push-send', status: 'ACTIVE' },
        { slug: 'storage-cleanup', status: 'ACTIVE' },
      ],
      { 'push-send': 503, 'storage-cleanup': 401 },
    )
    expect(statuses(r)).toEqual(['pass', 'fail', 'pass'])
  })
})
