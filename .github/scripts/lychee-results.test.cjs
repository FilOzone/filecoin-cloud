const assert = require('node:assert/strict')
const test = require('node:test')
const { parseResults } = require('./lychee-results.cjs')

const source = 'src/links.md'
const example = 'https://example.com/'
const row = (url, status, fields = {}) => ({
  url,
  status,
  span: { line: 3, column: 7 },
  duration: { secs: 0, nanos: 1000 },
  ...fields,
})
const ok = { text: '200 OK', code: 200 }

// Lychee 0.24.2 --verbose --format json groups responses by input file.
// unknown and unsupported have counts only. redirects overlap other counts.
function report(fields = {}) {
  return {
    total: 1,
    unique: 1,
    successful: 1,
    unknown: 0,
    unsupported: 0,
    timeouts: 0,
    redirects: 0,
    remaps: 0,
    excludes: 0,
    errors: 0,
    cached: 0,
    success_map: { [source]: [row(example, ok)] },
    error_map: {},
    timeout_map: {},
    suggestion_map: {},
    redirect_map: {},
    excluded_map: {},
    duration: { secs: 1, nanos: 0 },
    detailed_stats: true,
    ...fields,
  }
}

test('retains a successful URL and distinguishes a source exclusion from unverified counts', () => {
  const excluded = `${example}excluded`
  const result = parseResults(
    JSON.stringify(
      report({
        total: 4,
        unique: 4,
        unknown: 1,
        unsupported: 1,
        excludes: 1,
        excluded_map: {
          [source]: [
            row(excluded, {
              text: 'Excluded',
              details: "This is due to your 'exclude' values",
            }),
          ],
        },
      }),
    ),
  )
  assert.deepEqual(result.verified, new Set([example]))
  assert.deepEqual(result.excluded, new Set([excluded]))
  assert.equal(result.failed.size, 0)
})

test('surfaces 403 and 429 even if configuration accepted the HTTP response', () => {
  for (const [code, reason] of [
    [403, 'Forbidden'],
    [429, 'Too Many Requests'],
  ]) {
    for (const accepted of [false, true]) {
      const prefix = accepted ? '' : 'Rejected status code: '
      const status = {
        code,
        text: `${prefix}${code} ${reason}`,
      }
      const resultsBySource = { [source]: [row(example, status)] }
      const result = parseResults(
        report({
          successful: accepted ? 1 : 0,
          errors: accepted ? 0 : 1,
          success_map: accepted ? resultsBySource : {},
          error_map: accepted ? {} : resultsBySource,
        }),
      )
      assert.ok(result.failed.get(example).includes(String(code)))
      assert.ok(result.failed.get(example).includes(source))
      assert.equal(result.verified.has(example), false)
    }
  }
})

test('a scan with only timeouts reports its link as a failure', () => {
  const result = parseResults(
    report({
      successful: 0,
      timeouts: 1,
      success_map: {},
      timeout_map: {
        [source]: [
          row(example, { text: 'Timeout', details: 'Request timed out' }),
        ],
      },
    }),
  )
  assert.match(result.failed.get(example), /tim(eout|ed out)/i)
  assert.deepEqual(result.verified, new Set())
})

test('reports the successful redirect chain and retains the failed redirect as a failure', () => {
  const working = {
    origin: example,
    redirects: [
      { url: `${example}moved`, code: 301 },
      { url: `${example}home`, code: 308 },
    ],
  }
  const broken = {
    origin: `${example}broken`,
    redirects: [{ url: `${example}gone`, code: 302 }],
  }
  const result = parseResults(
    report({
      total: 2,
      unique: 2,
      errors: 1,
      redirects: 2,
      success_map: {
        [source]: [row(working.origin, ok, { redirects: working })],
      },
      error_map: {
        [source]: [
          row(
            broken.origin,
            {
              text: 'Rejected status code: 404 Not Found',
              code: 404,
            },
            { redirects: broken },
          ),
        ],
      },
      redirect_map: { [source]: [working, broken] },
    }),
  )
  assert.deepEqual(result.verified, new Set([working.origin]))
  assert.match(result.failed.get(broken.origin), /404/)
  assert.equal(result.redirects.length, 1)
  assert.match(result.redirects[0], /navigation/i)
  assert.ok(result.redirects[0].includes(working.redirects.at(-1).url))
  assert.equal(result.redirects[0].includes(broken.origin), false)
})

test('identifies the functional Google Forms, Cloudflare and GitHub redirects', () => {
  const cases = [
    [
      'https://docs.google.com/forms/d/e/abc/formResponse',
      'https://docs.google.com/forms/d/e/abc/viewform',
      /google forms/i,
    ],
    [
      'https://challenges.cloudflare.com/turnstile/v0/api.js',
      'https://challenges.cloudflare.com/turnstile/v0/g/abc/api.js',
      /turnstile/i,
    ],
    [
      'https://github.com/FilOzone/foc-problems/issues/new/choose',
      'https://github.com/login?return_to=example',
      /github login/i,
    ],
  ]
  for (const [origin, url, purpose] of cases) {
    const chain = { origin, redirects: [{ url, code: 302 }] }
    const result = parseResults(
      report({
        redirects: 1,
        success_map: { [source]: [row(origin, ok, { redirects: chain })] },
        redirect_map: { [source]: [chain] },
      }),
    )
    assert.match(result.redirects[0], purpose)
    assert.equal(result.failed.size, 0)
  }
})

test('an incomplete or malformed report cannot verify a previously failing URL', () => {
  assert.throws(() => parseResults('{'))
  const noSuccessMap = report()
  delete noSuccessMap.success_map
  const invalid = [
    noSuccessMap,
    report({ detailed_stats: false }),
    report({ total: 0, unique: 0, successful: 0, success_map: {} }),
    report({ errors: 1, error_map: {} }),
    report({ unique: 2, total: 2, successful: 2 }),
    report({ unknown: -1 }),
    report({ success_map: { [source]: [row(example, { text: '200 OK' })] } }),
    report({
      success_map: {
        [source]: [row(example, { text: '200 OK', code: '200' })],
      },
    }),
    report({
      errors: 1,
      successful: 0,
      success_map: {},
      error_map: {
        [source]: [
          row('error:', { text: 'Error reading input', details: source }),
        ],
      },
    }),
  ]
  for (const input of invalid) {
    assert.throws(() => parseResults(input), /invalid lychee report/i)
  }
})
