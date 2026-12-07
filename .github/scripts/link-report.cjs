const { readFileSync } = require('node:fs')
const { parseResults } = require('./lychee-results.cjs')

const title = 'Link Checker Report'
const label = 'broken-links'
const marker = '<!-- link-checker-state-v1:'

function findReport(issues) {
  const candidates = issues
    .filter(
      (issue) =>
        !issue.pull_request &&
        issue.title === title &&
        issue.user?.login === 'github-actions[bot]' &&
        issue.labels.some((item) => item.name === label),
    )
    .sort((a, b) => b.number - a.number)
  return (
    candidates.find(
      (issue) => issue.state === 'open' && issue.body?.includes(marker),
    ) ??
    candidates.find(
      (issue) =>
        issue.state === 'closed' &&
        issue.body?.includes(marker) &&
        issue.state_reason === 'completed',
    ) ??
    candidates.find((issue) => issue.state === 'open')
  )
}

function previousState(issue) {
  if (!issue) return { active: [] }
  const body = issue.body ?? ''
  if (body.includes(marker)) {
    const encoded = body.split(marker)[1].split('-->')[0].trim()
    return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
  }

  // Adopt the open report produced by create-issue-from-file on the first run.
  const firstSeen = issue.created_at.slice(0, 10)
  const urls = body.matchAll(
    /^\* (?:\[[ x]\] )?\[(?:\d{3}|ERROR|TIMEOUT)\] <([^>]+)>/gm,
  )
  return { active: Array.from(urls, (match) => [match[1], firstSeen]) }
}

function code(value) {
  const line = value.replace(/\s+/g, ' ')
  const ticks = line.match(/`+/g) ?? []
  const fence = '`'.repeat(Math.max(0, ...ticks.map((tick) => tick.length)) + 1)
  return `${fence} ${line} ${fence}`
}

function displayUrl(url) {
  return /^https?:\/\/[^\s<>]+$/.test(url) ? `<${url}>` : code(url)
}

function planReport(issues, results, inventory, run) {
  const issue = findReport(issues)
  const previous = previousState(issue)
  if (
    previous.number > run.number ||
    (previous.number === run.number && previous.attempt >= run.attempt)
  )
    return null

  const prior = new Map(previous.active)
  const active = new Map()
  const sections = new Map()
  function record(section, url, reason) {
    const first = prior.get(url) ?? run.date
    const detail = reason ? ` — ${code(reason)}` : ''
    if (!sections.has(section)) sections.set(section, [])
    sections
      .get(section)
      .push(
        `- ${displayUrl(url)}${detail} · First seen ${first} · Last checked ${run.date}`,
      )
    return first
  }

  for (const [url, reason] of results.failed) {
    const section = prior.has(url) ? 'Persistent failures' : 'New failures'
    active.set(url, record(section, url, reason))
  }
  for (const url of prior.keys()) {
    if (active.has(url)) continue
    if (results.verified.has(url)) record('Verified fixed', url)
    else if (results.excluded.has(url)) record('Excluded', url)
    else if (results.unverified.has(url) || inventory.has(url)) {
      active.set(
        url,
        record(
          'Still unverified',
          url,
          'In scan inputs without a verified response',
        ),
      )
    } else record('Removed from scan', url)
  }
  if (active.size === 0 && issue?.state !== 'open') return null

  const lines = [
    `**${active.size} outstanding ${active.size === 1 ? 'link' : 'links'}** · Last checked ${run.date} (UTC)`,
    '',
    `[Workflow run](${run.url}) · [Download full Lychee report](${run.artifactUrl})`,
  ]
  for (const section of [
    'New failures',
    'Persistent failures',
    'Still unverified',
    'Verified fixed',
    'Excluded',
    'Removed from scan',
  ]) {
    const rows = sections.get(section)
    if (rows) lines.push('', `## ${section}`, '', ...rows.sort())
  }
  if (results.redirects.length) {
    lines.push(
      '',
      '<details>',
      `<summary>Successful redirects (${results.redirects.length})</summary>`,
      '',
      ...results.redirects.map((redirect) => `- ${redirect}`),
      '',
      '</details>',
    )
  }

  // Keep transition state on the issue so it survives artifact expiry and runner restarts.
  const state = {
    number: run.number,
    attempt: run.attempt,
    active: [...active],
  }
  const encoded = Buffer.from(JSON.stringify(state)).toString('base64')
  const body = [...lines, '', `${marker}${encoded} -->`].join('\n')
  return { number: issue?.number, state: active.size ? 'open' : 'closed', body }
}

async function publishReport({ github, context, core }) {
  // Exit 2 is a completed scan with link failures. Other nonzero codes are tool errors.
  const exitCode = process.env.SCAN_EXIT_CODE
  if (!['0', '2'].includes(exitCode))
    throw new Error(`Incomplete Lychee run (exit ${exitCode})`)
  const results = parseResults(
    JSON.parse(readFileSync('lychee-report.json', 'utf8')),
  )
  if (exitCode === '2' && results.failed.size === 0)
    throw new Error('Lychee reported link failures without listing any URLs')
  const inventory = new Set(
    readFileSync('lychee-inputs.txt', 'utf8').split(/\r?\n/).filter(Boolean),
  )
  if (!inventory.size) throw new Error('Empty Lychee input inventory')

  const { issues } = github.rest
  const repo = context.repo
  const candidates = await github.paginate(issues.listForRepo, {
    ...repo,
    labels: label,
    state: 'all',
    per_page: 100,
  })
  const plan = planReport(candidates, results, inventory, {
    number: context.runNumber,
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    date: new Date().toISOString().slice(0, 10),
    url: `${process.env.GITHUB_SERVER_URL}/${repo.owner}/${repo.repo}/actions/runs/${context.runId}`,
    artifactUrl: process.env.REPORT_ARTIFACT_URL,
  })
  if (!plan) {
    core.info('No issue update needed.')
    return
  }
  await core.summary.addRaw(plan.body.split(marker)[0]).write()
  // Manual runs on feature branches can preview the report against the real scan.
  if (process.env.PUBLISH_REPORT !== 'true') return
  if (plan.number) {
    await issues.update({
      ...repo,
      issue_number: plan.number,
      body: plan.body,
      state: plan.state,
      ...(plan.state === 'closed' ? { state_reason: 'completed' } : {}),
    })
  } else {
    await issues.create({ ...repo, title, labels: [label], body: plan.body })
  }
}

module.exports = { planReport, publishReport }
