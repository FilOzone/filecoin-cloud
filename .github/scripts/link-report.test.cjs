const assert = require('node:assert/strict')
const test = require('node:test')
const { planReport } = require('./link-report.cjs')

const site = 'https://project.example/'
const docs = 'https://docs.example/'
const old = 'https://retired.example/'
const social = 'https://social.example/'
const repo = 'https://github.com/FilOzone/filecoin-cloud'
const title = 'Link Checker Report'

function results({
  failed = [],
  verified = [],
  excluded = [],
  unverified = [],
  redirects = [],
} = {}) {
  return {
    failed: new Map(failed),
    verified: new Set(verified),
    excluded: new Set(excluded),
    unverified: new Set(unverified),
    redirects,
  }
}

function run(number, date, attempt = 1) {
  const url = `${repo}/actions/runs/${10000 + number}`
  return { number, attempt, date, url, artifactUrl: `${url}/artifacts/1234` }
}

const first = run(52, '2026-11-15')
const second = run(53, '2026-11-22')
const third = run(54, '2026-11-29')

function issue(plan, overrides = {}) {
  return {
    number: plan.number ?? 415,
    state: plan.state,
    state_reason: plan.state === 'closed' ? 'completed' : null,
    title,
    body: plan.body,
    user: { login: 'github-actions[bot]', type: 'Bot' },
    labels: [{ name: 'broken-links' }],
    created_at: `${first.date}T10:11:33Z`,
    ...overrides,
  }
}

function visibleSection(body, heading) {
  const lines = body.replace(/<!--[\s\S]*?-->/g, '').split('\n')
  const start = lines.findIndex((line) =>
    line.toLowerCase().includes(heading.toLowerCase()),
  )
  assert.notEqual(start, -1, `Missing "${heading}" section`)
  const section = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s|^<details>|^<summary>/.test(line)) break
    section.push(line)
  }
  return section.join('\n')
}

function assertLists(body, heading, ...items) {
  const section = visibleSection(body, heading)
  for (const item of items) {
    assert.ok(
      section.includes(item),
      `Expected "${item}" under "${heading}"\n${section}`,
    )
  }
}

test('the first failure creates a report, and subsequent runs retain its history', () => {
  const failures = results({ failed: [[site, 'Timeout']] })
  const created = planReport([], failures, new Set([site]), first)
  assert.equal(created.state, 'open')
  assert.ok(!created.number)
  assertLists(created.body, 'New failures', site, first.date)

  const next = results({
    failed: [
      [site, 'Timeout'],
      [docs, 'HTTP 403'],
    ],
  })
  const updated = planReport(
    [issue(created)],
    next,
    new Set([site, docs]),
    second,
  )
  assert.equal(updated.number, 415)
  assert.equal(updated.state, 'open')
  assertLists(
    updated.body,
    'Persistent failures',
    site,
    first.date,
    second.date,
  )
  assertLists(updated.body, 'New failures', docs, second.date)
})

test('successful rechecks, exclusions, and removals have distinct outcomes', () => {
  const failures = results({
    failed: [
      [site, 'Timeout'],
      [social, 'HTTP 403'],
      [old, 'HTTP 404'],
    ],
  })
  const created = planReport([], failures, new Set([site, social, old]), first)
  const next = results({ verified: [site], excluded: [social] })
  const clean = planReport(
    [issue(created)],
    next,
    new Set([site, social]),
    second,
  )
  assert.equal(clean.number, 415)
  assert.equal(clean.state, 'closed')
  assertLists(clean.body, 'Verified fixed', site)
  assertLists(clean.body, 'Excluded', social)
  assertLists(clean.body, 'Removed from scan', old)
  assert.ok(!visibleSection(clean.body, 'Verified fixed').includes(social))
  assert.ok(!visibleSection(clean.body, 'Verified fixed').includes(old))
})

test('an in-scope failure without a successful recheck keeps the report open', () => {
  const failing = results({
    failed: [
      [site, 'HTTP 429'],
      [docs, 'Timeout'],
    ],
  })
  const inventory = new Set([site, docs])
  const created = planReport([], failing, inventory, first)
  // Site was explicitly unverified. Docs remains in the input inventory but has no result row.
  const inconclusive = planReport(
    [issue(created)],
    results({ unverified: [site] }),
    inventory,
    second,
  )
  assert.equal(inconclusive.state, 'open')
  assertLists(inconclusive.body, 'Still unverified', site, docs)

  const recovered = planReport(
    [issue(inconclusive)],
    results({ verified: [site, docs] }),
    inventory,
    third,
  )
  assert.equal(recovered.state, 'closed')
  assertLists(recovered.body, 'Verified fixed', site, docs)
})

test('a regression reopens the same report after a clean run', () => {
  const failing = results({ failed: [[site, 'Timeout']] })
  const inventory = new Set([site])
  const created = planReport([], failing, inventory, first)
  const clean = planReport(
    [issue(created)],
    results({ verified: [site] }),
    inventory,
    second,
  )
  assert.equal(clean.state, 'closed')
  const oldUnmanaged = issue(
    { state: 'open', body: '# Summary' },
    { number: 393 },
  )
  const reopened = planReport(
    [oldUnmanaged, issue(clean)],
    failing,
    inventory,
    third,
  )
  assert.equal(reopened.number, 415)
  assert.equal(reopened.state, 'open')
  assertLists(reopened.body, 'New failures', site, third.date)
})

test('updates the latest legacy bot report and imports its observed failures', () => {
  const npm = 'https://www.npmjs.com/package/foc-cli'
  const legacyBody = [
    '# Summary',
    '',
    '## Errors per input',
    '',
    '### Errors in src/app/showcase/data/agent-resources.ts',
    '',
    `* [403] <${npm}> (at 10:14) | Rejected status code: 403 Forbidden`,
    '',
    '[Full Github Actions output](https://github.com/FilOzone/filecoin-cloud/actions/runs/47637001291?check_suite_focus=true)',
  ].join('\n')
  const previous = issue(
    { state: 'open', body: legacyBody },
    { number: 411, created_at: '2026-11-29T10:08:23Z' },
  )
  const latest = issue(
    { state: 'open', body: legacyBody },
    { number: 415, created_at: '2026-12-06T10:11:33Z' },
  )
  const update = planReport(
    [previous, latest],
    results({ failed: [[npm, 'HTTP 403']] }),
    new Set([npm]),
    run(55, '2026-12-07'),
  )
  assert.equal(update.number, 415)
  assertLists(update.body, 'Persistent failures', npm)
})

test('human reports are ignored even when their title, label, and body match', () => {
  const failing = results({ failed: [[site, 'Timeout']] })
  const inventory = new Set([site])
  const created = planReport([], failing, inventory, first)
  const human = issue(created, {
    number: 999,
    user: { login: 'maintainer', type: 'User' },
  })
  assert.ok(!planReport([human], failing, inventory, second).number)
  assert.equal(
    planReport([human], results({ verified: [site] }), inventory, second),
    null,
  )
})

test('a clean run with no managed report has nothing to publish', () => {
  assert.equal(
    planReport([], results({ verified: [site] }), new Set([site]), first),
    null,
  )
})

test('another clean run preserves the closed report and its record of verified fixes', () => {
  const inventory = new Set([site])
  const failing = results({ failed: [[site, 'Timeout']] })
  const successful = results({ verified: [site] })
  const created = planReport([], failing, inventory, first)
  const clean = planReport([issue(created)], successful, inventory, second)
  assertLists(clean.body, 'Verified fixed', site)
  assert.equal(planReport([issue(clean)], successful, inventory, third), null)
})

test('stale or duplicate run attempts cannot replace the latest result', () => {
  const inventory = new Set([site])
  const failing = results({ failed: [[site, 'Timeout']] })
  const latestRun = run(second.number, second.date, 2)
  const created = planReport([], failing, inventory, latestRun)
  const clean = results({ verified: [site] })
  for (const stale of [run(first.number, first.date, 3), second, latestRun]) {
    assert.equal(planReport([issue(created)], clean, inventory, stale), null)
  }
  const newer = planReport(
    [issue(created)],
    clean,
    inventory,
    run(second.number, second.date, 3),
  )
  assert.equal(newer.state, 'closed')
})
