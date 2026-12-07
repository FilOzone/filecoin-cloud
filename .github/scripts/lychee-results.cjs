// Lychee 0.24.2 reports per-URL results in maps keyed by the input file.
// Unknown and unsupported URLs only contribute to counters, so absence from
// these maps cannot establish that a previously failing link was removed.
function requireResult(condition, message) {
  if (!condition) throw new Error(`Invalid Lychee report: ${message}`)
}

function entries(report, name, counter) {
  const map = report[name]
  requireResult(map && typeof map === 'object' && !Array.isArray(map), name)
  const rows = []
  for (const [source, items] of Object.entries(map)) {
    requireResult(source && Array.isArray(items), name)
    for (const item of items) rows.push({ source, item })
  }
  // Lychee deduplicates map entries within an input, but counts every result.
  const count = report[counter]
  requireResult(
    count === 0 ? rows.length === 0 : rows.length > 0 && rows.length <= count,
    `${name} disagrees with ${counter}`,
  )
  return rows
}

function diagnosis(status, kind) {
  if (status.code === 403) return 'HTTP 403 Forbidden (checker blocked)'
  if (status.code === 429) return 'HTTP 429 Too Many Requests (rate limited)'
  if (kind === 'timeout_map') return 'Timeout (request timed out)'
  if (status.code) {
    return status.text.includes(String(status.code))
      ? status.text
      : `HTTP ${status.code} (${status.text})`
  }
  return status.details || status.text
}

function redirectPurpose(origin, destination) {
  const from = new URL(origin)
  const to = new URL(destination)
  if (from.origin === to.origin) {
    if (
      from.origin === 'https://docs.google.com' &&
      from.pathname.startsWith('/forms/') &&
      from.pathname.endsWith('/formResponse') &&
      to.pathname === from.pathname.replace(/formResponse$/, 'viewform')
    ) {
      return 'Expected Google Forms submission redirect'
    }
    if (
      from.origin === 'https://challenges.cloudflare.com' &&
      from.pathname === '/turnstile/v0/api.js' &&
      to.pathname.startsWith('/turnstile/v0/')
    ) {
      return 'Expected Cloudflare Turnstile script redirect'
    }
    if (
      from.origin === 'https://github.com' &&
      /\/issues\/new(?:\/choose)?\/?$/.test(from.pathname) &&
      to.pathname === '/login'
    ) {
      return 'Expected GitHub login redirect'
    }
  }
  return 'Navigation redirect'
}

function inlineUrl(url) {
  return `\`${url.replace(/`/g, '%60').replace(/\s/g, encodeURIComponent)}\``
}

function parseResults(rawJSON) {
  const report = typeof rawJSON === 'string' ? JSON.parse(rawJSON) : rawJSON
  requireResult(report?.detailed_stats === true, 'detailed statistics required')
  const statuses = [
    'successful',
    'errors',
    'timeouts',
    'excludes',
    'unknown',
    'unsupported',
  ]
  for (const key of ['total', 'unique', 'redirects', ...statuses]) {
    requireResult(Number.isSafeInteger(report[key]) && report[key] >= 0, key)
  }
  requireResult(
    report.unique > 0 &&
      report.unique <= report.total &&
      statuses.reduce((sum, key) => sum + report[key], 0) === report.total,
    'empty or inconsistent scan',
  )

  const failures = new Map()
  const verified = new Set()
  const excluded = new Set()
  const observed = new Set()
  const maps = {
    success_map: 'successful',
    error_map: 'errors',
    timeout_map: 'timeouts',
    excluded_map: 'excludes',
  }
  for (const [kind, counter] of Object.entries(maps)) {
    for (const { source, item } of entries(report, kind, counter)) {
      const { url, status, span } = item
      requireResult(
        typeof url === 'string' && URL.canParse(url),
        `invalid URL in ${source}`,
      )
      requireResult(url !== 'error:', `could not process input ${source}`)
      requireResult(
        typeof status?.text === 'string' && status.text.length > 0,
        `missing status in ${source}`,
      )
      if (kind === 'success_map' || status.code !== undefined) {
        requireResult(
          Number.isInteger(status.code) &&
            status.code >= 100 &&
            status.code <= 999,
          `invalid status code in ${source}`,
        )
      }
      observed.add(url)
      if (kind === 'excluded_map') {
        excluded.add(url)
      } else if (kind === 'success_map' && status.code < 300) {
        verified.add(url)
      } else {
        if (!failures.has(url)) failures.set(url, new Set())
        const location = span?.line ? `${source}:${span.line}` : source
        failures
          .get(url)
          .add(`${diagnosis(status, kind)} in ${location}`.replace(/\s+/g, ' '))
      }
    }
  }
  requireResult(
    observed.size <= report.unique &&
      observed.size + report.unknown + report.unsupported >= report.unique,
    'missing per-URL results',
  )

  const failed = new Map()
  for (const [url, diagnoses] of failures) {
    failed.set(url, [...diagnoses].sort().join('; '))
    verified.delete(url)
    excluded.delete(url)
  }
  for (const url of verified) excluded.delete(url)

  const redirects = new Set()
  for (const { item } of entries(report, 'redirect_map', 'redirects')) {
    const { origin, redirects: hops } = item
    requireResult(
      typeof origin === 'string' &&
        URL.canParse(origin) &&
        Array.isArray(hops) &&
        hops.length > 0,
      'invalid redirect chain',
    )
    for (const hop of hops) {
      requireResult(
        typeof hop.url === 'string' &&
          URL.canParse(hop.url) &&
          Number.isInteger(hop.code),
        'invalid redirect hop',
      )
    }
    if (!verified.has(origin)) continue
    const destination = hops.at(-1).url
    redirects.add(
      `${redirectPurpose(origin, destination)}: ${inlineUrl(origin)} → ${inlineUrl(destination)}`,
    )
  }

  return {
    failed,
    verified,
    excluded,
    unverified: new Set(),
    redirects: [...redirects].sort(),
  }
}

module.exports = { parseResults }
