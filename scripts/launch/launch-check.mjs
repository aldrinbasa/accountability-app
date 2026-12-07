#!/usr/bin/env node
// Launch check (Story 7.6, docs/launch-checklist.md). Runs inside the CI deploy jobs with that
// job's GitHub environment secrets in its env: warn mode on dev (problems are warnings, exit 0),
// fail mode on prod (any failed check exits 1, after the deploy is live, so it flags rather than
// blocks). Node built-ins only, so the deploy job needs no npm install.
//
//   node scripts/launch/launch-check.mjs --env dev|prod --mode warn|fail --only secrets
//     the preflight: required GitHub secret names (before anything is pushed)
//   node scripts/launch/launch-check.mjs --env dev|prod --mode warn|fail --site <url> [--other-site <url>]
//     the full check after the app deploy: secrets, Vercel env names, hosted Auth config, Edge
//     Functions (deployed, 401 without their secret), tick, security report, migrations, a scan of
//     the live bundle for secrets, VAPID pair distinct from --other-site, and the launch baseline
//
// Reads only names and non-secret settings from the APIs. Secret values (the env's and the project's
// non-anon Supabase keys) stay in memory for fixed-string compares and are never printed: every line
// written goes through redact().
import { appendFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  BUNDLE_SECRET_NAMES,
  EDGE_FUNCTIONS,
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
  migrationVersions,
  precacheScripts,
  renderSummary,
  scanBundle,
  vercelTarget,
} from './checks.mjs'

const usage =
  'usage: launch-check.mjs --env dev|prod --mode warn|fail (--only secrets | --site <url> [--other-site <url>])'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]
    const value = argv[i + 1]
    if (!key?.startsWith('--') || value === undefined) throw new Error(usage)
    args[key.slice(2)] = value
  }
  if (!['dev', 'prod'].includes(args.env) || !['warn', 'fail'].includes(args.mode))
    throw new Error(usage)
  if (args.only !== undefined && args.only !== 'secrets') throw new Error(usage)
  if (args.only === undefined && !args.site) throw new Error(usage)
  for (const flag of ['site', 'other-site']) {
    if (args[flag] !== undefined && !/^https:\/\/[^/]+/.test(args[flag])) {
      throw new Error(`--${flag} must be an https:// URL`)
    }
  }
  return args
}

const TIMEOUT_MS = 30_000

async function request(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ATTEMPTS = 3

// Up to 3 tries (2 s, 4 s apart) on a network error, 429 or 5xx, so one blip never fails prod.
async function withRetry(label, run) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (attempt > 1) await sleep(2000 * (attempt - 1))
    try {
      const res = await run()
      if (res.ok) return res
      console.log(`${label}: HTTP ${res.status} (attempt ${attempt})`)
      if (res.status !== 429 && res.status < 500) return null
    } catch (error) {
      console.log(`${label}: ${error?.name ?? 'error'} (attempt ${attempt})`)
    }
  }
  return null
}

// JSON body of a 2xx answer, or null on any error (the check then reads "not verified").
async function getJson(url, init = {}, label = url) {
  const res = await withRetry(label, () => request(url, init))
  try {
    return res ? await res.json() : null
  } catch {
    console.log(`${label}: unreadable answer`)
    return null
  }
}

async function getText(url, label = url) {
  const res = await withRetry(label, () =>
    request(url, { headers: { 'Cache-Control': 'no-cache' } }),
  )
  try {
    return res ? await res.text() : null
  } catch {
    return null
  }
}

// The live bundle: sw.js, index.html and every precached JS asset, as { assets: [{ name, text }],
// missed }; assets is null when sw.js cannot be read. missed counts files that could not be read.
async function liveBundle(site) {
  const base = site.replace(/\/+$/, '')
  const sw = await getText(`${base}/sw.js`, 'sw.js')
  if (sw === null) return { assets: null, missed: 0 }
  const scripts = precacheScripts(sw, base)
  if (scripts.length === 0) {
    console.log('sw.js lists no JS assets')
    return { assets: null, missed: 0 }
  }
  const assets = [{ name: 'sw.js', text: sw }]
  let missed = 0
  for (const url of [`${base}/index.html`, ...scripts]) {
    const text = await getText(url, url.slice(base.length + 1))
    if (text === null) missed += 1
    else assets.push({ name: url.slice(base.length + 1) || url, text })
  }
  return { assets, missed }
}

// A select through the Management API query endpoint: the first column of the first row, or null.
async function queryValue(api, auth, sql, label) {
  const rows = await getJson(
    `${api}/database/query`,
    {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    },
    label,
  )
  const value = Array.isArray(rows) && rows[0] ? Object.values(rows[0])[0] : null
  if (typeof value !== 'string') return value ?? null
  try {
    return JSON.parse(value)
  } catch {
    console.log(`${label}: unreadable answer`)
    return null
  }
}

const AUTH_FIELDS = [
  'site_url',
  'uri_allow_list',
  'mailer_otp_exp',
  'security_captcha_enabled',
  'security_captcha_provider',
  'external_google_enabled',
  'smtp_host',
  'smtp_admin_email',
  'rate_limit_email_sent',
]

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const env = process.env
  const secretValues = BUNDLE_SECRET_NAMES.map((name) => env[name]).filter(Boolean)
  const results = [...evaluateSecrets(env)]

  if (args.only !== 'secrets') {
    const ref = (env.SUPABASE_PROJECT_REF ?? '').trim()
    const api = `https://api.supabase.com/v1/projects/${ref}`
    const auth = { Authorization: `Bearer ${(env.SUPABASE_ACCESS_TOKEN ?? '').trim()}` }

    const vercel = await getJson(
      `https://api.vercel.com/v9/projects/${encodeURIComponent((env.VERCEL_PROJECT_ID ?? '').trim())}/env?teamId=${encodeURIComponent((env.VERCEL_ORG_ID ?? '').trim())}`,
      { headers: { Authorization: `Bearer ${(env.VERCEL_TOKEN ?? '').trim()}` } },
      'Vercel env list',
    )
    const vercelEnvs = Array.isArray(vercel?.envs)
      ? vercel.envs.map((e) => ({ key: e.key, target: e.target }))
      : null
    results.push(...evaluateVercelEnv(vercelEnvs, vercelTarget(args.env)))

    const rawAuth = await getJson(`${api}/config/auth`, { headers: auth }, 'Auth config')
    const authCfg = rawAuth ? Object.fromEntries(AUTH_FIELDS.map((k) => [k, rawAuth[k]])) : null
    results.push(
      ...evaluateAuth(authCfg, { site: args.site, env: args.env, authSiteUrl: env.AUTH_SITE_URL }),
    )

    const fnList = await getJson(`${api}/functions`, { headers: auth }, 'Functions list')
    const probes = {}
    for (const slug of EDGE_FUNCTIONS) {
      probes[slug] = null
      let lastStatus = null
      for (let attempt = 1; attempt <= 3 && probes[slug] === null; attempt += 1) {
        if (attempt > 1) await sleep(2000 * attempt)
        try {
          const res = await request(`https://${ref}.supabase.co/functions/v1/${slug}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
          lastStatus = res.status
          if (res.status < 500) probes[slug] = res.status
          else console.log(`${slug} probe: HTTP ${res.status} (attempt ${attempt})`)
        } catch (error) {
          console.log(`${slug} probe: ${error?.name ?? 'error'} (attempt ${attempt})`)
        }
      }
      // A function that keeps answering 5xx is a failure, not "no answer".
      if (probes[slug] === null && lastStatus !== null) probes[slug] = lastStatus
    }
    results.push(
      ...evaluateFunctions(
        Array.isArray(fnList) ? fnList.map((f) => ({ slug: f.slug, status: f.status })) : null,
        probes,
      ),
    )

    // Two queries, so one failing function does not hide the other's checks.
    const health = await queryValue(
      api,
      auth,
      'select private.daily_health() as health',
      'Health query',
    )
    const report = await queryValue(
      api,
      auth,
      'select private.launch_report() as launch',
      'Report query',
    )
    results.push(...evaluateHealth(health))
    results.push(...evaluateReport(report))

    const here = dirname(fileURLToPath(import.meta.url))
    const repo = migrationVersions(readdirSync(join(here, '..', '..', 'supabase', 'migrations')))
    results.push(...evaluateMigrations(report ? report.migrations : null, repo))

    // The project's own keys other than anon/publishable: held in memory for the scan only.
    const keys = await getJson(`${api}/api-keys?reveal=true`, { headers: auth }, 'API keys')
    // A key value counts only when revealed: masked answers (dots, asterisks, short) are skipped.
    const revealed = (v) => typeof v === 'string' && v.length >= 20 && !/[•*]/.test(v)
    const projectKeys = Array.isArray(keys)
      ? keys
          .filter((k) => k.name !== 'anon' && k.type !== 'publishable' && revealed(k.api_key))
          .map((k) => ({ name: `Supabase key "${k.name}"`, value: k.api_key }))
      : []
    secretValues.push(...projectKeys.map((k) => k.value))
    const masked = Array.isArray(keys)
      ? keys.filter((k) => k.name !== 'anon' && k.type !== 'publishable' && !revealed(k.api_key))
      : []
    const scanSecrets = [
      ...BUNDLE_SECRET_NAMES.map((name) => ({ name, value: env[name] })),
      ...projectKeys,
    ]
    const bundle = await liveBundle(args.site)
    results.push(...scanBundle(bundle.assets, scanSecrets, bundle.missed))
    // The patterns still catch a service_role JWT or an sb_secret_ key, so these stay warnings.
    if (!Array.isArray(keys) || masked.length > 0) {
      results.push({
        area: 'Bundle',
        check: 'Supabase service keys scanned',
        status: 'warn',
        note: !Array.isArray(keys)
          ? 'Partly verified: could not read the project API keys; only the patterns were checked.'
          : `Partly verified: no value for ${masked.map((k) => k.name).join(', ')}; only the patterns were checked.`,
      })
    }

    if (args['other-site']) {
      const other = await liveBundle(args['other-site'])
      results.push(...evaluateVapidDistinct(other.assets, env.VAPID_PUBLIC_KEY))
    }

    results.push(...baseline(report, health))
  }

  const summary = renderSummary(
    results,
    { env: args.env, mode: args.mode, site: args.site },
    secretValues,
  )
  console.log(summary)
  for (const line of annotations(results, args.mode, secretValues)) console.log(line)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`)
  process.exitCode = exitCode(results, args.mode)
}

main().catch((error) => {
  // Never echo a request or env value: only the message, which this script builds from names.
  // Warn mode (dev) stays a warning even here; fail mode (prod) fails.
  const argv = process.argv
  const failMode = argv[argv.indexOf('--mode') + 1] === 'fail'
  console.log(
    `::${failMode ? 'error' : 'warning'}::Launch check could not run: ${error?.message ?? error}`,
  )
  process.exitCode = failMode ? 2 : 0
})
