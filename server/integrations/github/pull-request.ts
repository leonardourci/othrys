import { runFile, runProcess } from '#core/run-process.ts'
import { log } from '#core/diagnostics.ts'
import { resolve } from 'node:path'
import type { SourceNote } from '#tasks/model.ts'
import { failedChecks, pendingChecks, type LinkState, type PendingWorkflow } from '#tasks/delivery/model.ts'

const VIEW_TIMEOUT_MS = 30_000
const API_PAGE_SIZE = 100
const BODY_MAX = 8000
const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/
const PULL_REQUEST_QUERY = 'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){url title state isDraft mergeable baseRefName headRefName headRefOid headRepository{nameWithOwner} author{login} comments{totalCount} reviews{totalCount} commits(last:1){nodes{commit{oid statusCheckRollup{contexts{checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}}}}'
const PASSED_CHECK_STATES = new Set([
  'SUCCESS',
  'NEUTRAL',
])
const FAILED_CHECK_STATES = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE',
  'CANCELLED',
  'ERROR',
])
const SKIPPED_CHECK_STATES = new Set([
  'SKIPPED',
  'EXPECTED',
])
const MERGEABLE_CONFLICTS: Record<string, boolean | undefined> = {
  MERGEABLE: false,
  CONFLICTING: true,
}

export function ghAxi() {
  const override = process.env.OTHRYS_GH_AXI

  return override ? resolve(override) : 'gh-axi'
}

export function ghAxiErrorCode({ error }: { error: unknown }): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined
  }

  const {
    stdout,
    stderr,
  } = error as {
    stdout?: unknown
    stderr?: unknown
  }

  for (const output of [
    stdout,
    stderr,
  ]) {
    const code = typeof output === 'string' ? /^code: (\S+)[ \t]*\r?$/m.exec(output)?.[1] : undefined

    if (code) {
      return code
    }
  }

  return undefined
}

// One `  key: value` field of gh-axi's TOON output; a quoted value is a JSON string.
function field({
  out,
  key,
}: {
  out: string
  key: string
}): string | undefined {
  const line = new RegExp(
    `^ {2}${key}: (.*)$`,
    'm',
  ).exec(out)?.[1]

  if (line === undefined) {
    return undefined
  }

  if (!line.startsWith('"')) {
    return line
  }

  try {
    return JSON.parse(line) as string
  } catch {
    return undefined
  }
}

// The description without its collapsed blocks and HTML comments, which hold
// generated evidence and template markers rather than what the change is.
function description({ body }: { body: string }): string {
  const text = body
    .replace(
      /<details>[\s\S]*?<\/details>/g,
      '',
    )
    .replace(
      /<!--[\s\S]*?-->/g,
      '',
    )
    .replace(
      /\n{3,}/g,
      '\n\n',
    )
    .trim()

  return text.length > BODY_MAX ? `${text.slice(
    0,
    BODY_MAX,
  )}…` : text
}

// The pull request as a context note, or null when it is not a GitHub pull request
// URL or gh-axi cannot read it. The ref carries the text, so an edited description
// becomes a new note and the earlier one stays.
export async function pullRequestNote({ url }: { url: string }): Promise<SourceNote | null> {
  const pr = PR_URL.exec(url)

  if (!pr) {
    return null
  }

  const [
    , owner,
    repo,
    number,
  ] = pr
  const result = await runProcess({
    command: ghAxi(),
    args: [
      'pr',
      'view',
      number!,
      '--repo',
      `${owner}/${repo}`,
      '--full',
    ],
    cacheMs: 0,
    timeout: VIEW_TIMEOUT_MS,
  })

  if (result.status !== 0) {
    return null
  }

  const title = field({
    out: result.stdout,
    key: 'title',
  })

  if (!title) {
    return null
  }

  const body = description({
    body: field({
      out: result.stdout,
      key: 'body',
    }) ?? '',
  })
  const text = `Pull request #${number}: ${title}${body ? `\n\n${body}` : ''}`

  return {
    kind: 'context',
    source: 'github',
    text,
    ref: `pr:${url}:${text}`,
  }
}

export async function pullRequestState({ url }: { url: string }): Promise<LinkState | undefined> {
  const status = await pullRequestObservation({ url })

  if (status?.state === 'merged' && !await pullRequestLanding({ url })) {
    return undefined
  }

  return status?.state
}

export class MergeRejectedError extends Error {}

export interface PullRequestLanding {
  head: string
  merge: string
  branch?: string
  base?: string
}

export async function pullRequestLanding(
  { url }: { url: string },
): Promise<PullRequestLanding | undefined> {
  if (!pullRequestRef({ url })) {
    return undefined
  }

  const details = await pullRequestDetails({ url })

  return landingFromDetails({ details })
}

function landingFromDetails({ details }: {
  details: PullRequestDetails
}): PullRequestLanding | undefined {
  if (!details.merged || !details.merge) {
    return undefined
  }

  const landing: PullRequestLanding = {
    head: details.head,
    merge: details.merge,
  }

  if (details.branch) {
    landing.branch = details.branch
    landing.base = details.base
  }

  return landing
}

export async function githubApi({
  args,
  fresh = false,
  body,
}: {
  args: string[]
  fresh?: boolean
  body?: unknown
}): Promise<unknown> {
  const readOnly = args.length === 1 && args[0]?.startsWith('/')
  const { stdout } = await runFile({
    command: ghAxi(),
    args: [
      'api',
      ...args,
      ...body === undefined ? [] : [
        '--input',
        '-',
      ],
      '--jq',
      '{payload: tojson}',
      '--full',
    ],
    input: body === undefined ? undefined : JSON.stringify(body),
    cacheMs: readOnly && !fresh ? 0 : undefined,
    options: { timeout: VIEW_TIMEOUT_MS },
  })
  const encoded = /^payload: (.+)$/m.exec(stdout)?.[1]

  if (!encoded) {
    throw new Error('gh-axi returned no API payload')
  }

  return JSON.parse(JSON.parse(encoded) as string) as unknown
}

export async function githubApiPages({
  path,
  key,
}: {
  path: string
  key?: string
}): Promise<unknown[]> {
  const result: unknown[] = []
  const separator = path.includes('?') ? '&' : '?'

  for (let page = 1; ; page++) {
    const pagePath = `${path}${separator}per_page=${API_PAGE_SIZE}&page=${page}`
    const value = await githubApi({ args: [pagePath] })
    let items: unknown = value

    if (key) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('expected a GitHub object')
      }

      items = (value as Record<string, unknown>)[key]
    }

    if (!Array.isArray(items)) {
      throw new Error('expected a GitHub list')
    }

    result.push(...items)

    if (items.length < API_PAGE_SIZE) {
      return result
    }
  }
}

export interface PullRequestDetails {
  head: string
  branch?: string
  headRepo?: string
  base: string
  merged: boolean
  mergedAt?: string
  merge?: string
  open: boolean
  draft: boolean
}

export async function pullRequestDetails({ url }: { url: string }): Promise<PullRequestDetails> {
  const pr = pullRequestRef({ url })

  if (!pr) {
    throw new Error(`not a GitHub pull request: ${url}`)
  }

  return parsePullRequestDetails({
    input: await githubApi({
      args: [`/repos/${pr.repo}/pulls/${pr.number}`],
      fresh: true,
    }),
  })
}

function parsePullRequestDetails({ input }: { input: unknown }): PullRequestDetails {
  const value = input as {
    head?: {
      sha?: unknown
      ref?: unknown
      repo?: { full_name?: unknown } | null
    }
    base?: { ref?: unknown }
    merged_at?: unknown
    merged?: unknown
    merge_commit_sha?: unknown
    state?: unknown
    draft?: unknown
  } | null
  const head = value?.head?.sha
  const base = value?.base?.ref
  const merge = value?.merge_commit_sha

  if (typeof head !== 'string' || !/^[a-f0-9]{40,64}$/.test(head)
    || typeof base !== 'string' || !base || typeof value?.merged !== 'boolean'
    || typeof value.draft !== 'boolean' || ![
    'open',
    'closed',
  ].includes(String(value.state))) {
    throw new Error('GitHub pull request metadata is unreadable')
  }

  if (value.merged && (typeof merge !== 'string' || !/^[a-f0-9]{40,64}$/.test(merge))) {
    throw new Error('GitHub merge confirmation has no merge commit')
  }

  return {
    head,
    branch: typeof value.head?.ref === 'string' ? value.head.ref : undefined,
    headRepo: typeof value.head?.repo?.full_name === 'string' ? value.head.repo.full_name : undefined,
    base,
    merged: value.merged,
    mergedAt: typeof value.merged_at === 'string' ? value.merged_at : undefined,
    merge: value.merged ? merge as string : undefined,
    open: value.state === 'open',
    draft: value.draft,
  }
}

interface CheckStateCount {
  state: string
  count: number
}

interface PullRequestNode {
  url?: unknown
  title?: unknown
  state?: unknown
  isDraft?: unknown
  mergeable?: unknown
  baseRefName?: unknown
  headRefName?: unknown
  headRefOid?: unknown
  headRepository?: { nameWithOwner?: unknown } | null
  author?: { login?: unknown } | null
  comments?: { totalCount?: unknown }
  reviews?: { totalCount?: unknown }
  commits?: {
    nodes?: ({
      commit?: {
        oid?: unknown
        statusCheckRollup?: {
          contexts?: {
            checkRunCountsByState?: CheckStateCount[]
            statusContextCountsByState?: CheckStateCount[]
          }
        } | null
      }
    } | null)[]
  }
}

interface PullRequestChecks {
  summary: string
  failed: number
  pending: number
}

export interface PullRequestObservation {
  url?: string
  title?: string
  state: LinkState
  draft: boolean
  checks?: PullRequestChecks
  head?: string
  pendingWorkflows?: PendingWorkflow[] | null
  // Conversation comments and reviews together.
  comments: number
  reviewCount: number
  mergeability?: PullRequestMergeability
}

export interface PullRequestStatus extends PullRequestObservation {
  checks: PullRequestChecks
}

// gh-axi's checks line ("3 passed, 1 failed, 1 skipped, 6 total").
function checkCounts({ summary }: { summary: string }): PullRequestChecks {
  return {
    summary,
    failed: failedChecks({ checks: summary }),
    pending: pendingChecks({ checks: summary }),
  }
}

export function pullRequestRef({ url }: { url: string }): {
  number: string
  repo: string
} | undefined {
  const pr = PR_URL.exec(url)

  return pr ? {
    number: pr[3]!,
    repo: `${pr[1]}/${pr[2]}`,
  } : undefined
}

export async function pullRequestStatus(
  { url }: { url: string },
): Promise<PullRequestStatus | undefined> {
  const status = await pullRequestObservation({ url })

  if (!status) {
    return undefined
  }

  if (!status.checks) {
    throw new Error('GitHub pull request checks could not be verified against a stable head')
  }

  return {
    ...status,
    checks: status.checks,
  }
}

export function pullRequestObservation(
  { url }: { url: string },
): Promise<PullRequestObservation | undefined> {
  return readPullRequestStatus({
    url,
    retry: true,
    retryWorkflows: true,
  })
}

async function readPullRequestStatus({
  url,
  retry,
  retryWorkflows,
}: {
  url: string
  retry: boolean
  retryWorkflows: boolean
}): Promise<PullRequestObservation | undefined> {
  const pr = pullRequestRef({ url })

  if (!pr) {
    return undefined
  }

  const [
    owner,
    name,
  ] = pr.repo.split('/')
  const response = await githubApi({
    args: [
      'POST',
      'graphql',
      '--field',
      `query=${PULL_REQUEST_QUERY}`,
      '--field',
      `owner=${owner}`,
      '--field',
      `repo=${name}`,
      '--field',
      `number=${pr.number}`,
    ],
  }) as { data?: { repository?: { pullRequest?: PullRequestNode | null } | null } } | null
  const node = response?.data?.repository?.pullRequest
  const state = typeof node?.state === 'string' ? node.state.toLowerCase() : undefined

  if (!node || (state !== 'open' && state !== 'merged' && state !== 'closed')) {
    throw new Error('GitHub returned no recognized pull request state')
  }

  const canonicalUrl = node.url

  if (typeof canonicalUrl !== 'string' || !pullRequestRef({ url: canonicalUrl })) {
    throw new Error('GitHub pull request has no canonical URL')
  }

  const commit = node.commits?.nodes?.[0]?.commit
  const currentHead = typeof node.headRefOid === 'string' ? node.headRefOid : undefined
  const sameHead = Boolean(currentHead) && commit?.oid === currentHead

  if (!sameHead && retry) {
    return readPullRequestStatus({
      url,
      retry: false,
      retryWorkflows,
    })
  }

  const head = sameHead ? currentHead : undefined
  const contexts = commit?.statusCheckRollup?.contexts
  const checks = head ? checkCounts({
    summary: checksSummary({
      counts: [
        ...contexts?.checkRunCountsByState ?? [],
        ...contexts?.statusContextCountsByState ?? [],
      ],
    }),
  }) : undefined
  let pendingWorkflows: PendingWorkflow[] | null | undefined

  if (state === 'open' && head && checks && checks.pending > 0) {
    pendingWorkflows = null

    try {
      pendingWorkflows = await pendingPullRequestWorkflows({
        ...pr,
        head,
        branch: typeof node.headRefName === 'string' ? node.headRefName : undefined,
        headRepo: typeof node.headRepository?.nameWithOwner === 'string' ? node.headRepository.nameWithOwner : undefined,
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'follow.workflows',
        error: new Error(
          `Could not read workflow timing for ${url}`,
          { cause: error },
        ),
      })
    }
  }

  if (retryWorkflows && pendingWorkflows?.length === 0) {
    return readPullRequestStatus({
      url,
      retry,
      retryWorkflows: false,
    })
  }

  const reviewCount = totalCount({ connection: node.reviews })

  return {
    url: canonicalUrl,
    head,
    pendingWorkflows,
    title: typeof node.title === 'string' ? node.title : undefined,
    state,
    draft: node.isDraft !== false,
    checks,
    comments: totalCount({ connection: node.comments }) + reviewCount,
    reviewCount,
    mergeability: {
      base: typeof node.baseRefName === 'string' ? node.baseRefName : '',
      author: node.author?.login,
      conflicts: MERGEABLE_CONFLICTS[String(node.mergeable)],
    },
  }
}

function totalCount({ connection }: { connection?: { totalCount?: unknown } | null }): number {
  return typeof connection?.totalCount === 'number' ? connection.totalCount : 0
}

function checksSummary({ counts }: { counts: CheckStateCount[] }): string {
  let passed = 0
  let failed = 0
  let skipped = 0
  let total = 0

  for (const {
    state,
    count,
  } of counts) {
    total += count

    if (PASSED_CHECK_STATES.has(state)) {
      passed += count
    } else if (FAILED_CHECK_STATES.has(state)) {
      failed += count
    } else if (SKIPPED_CHECK_STATES.has(state)) {
      skipped += count
    }
  }

  if (total === 0) {
    return '0 passed, 0 failed'
  }

  const parts = [
    `${passed} passed`,
    `${failed} failed`,
  ]

  if (skipped > 0) {
    parts.push(`${skipped} skipped`)
  }

  parts.push(`${total} total`)

  return parts.join(', ')
}

async function pendingPullRequestWorkflows({
  repo,
  number,
  head,
  branch,
  headRepo,
}: {
  repo: string
  number: string
  head: string
  branch?: string
  headRepo?: string
}): Promise<PendingWorkflow[]> {
  const runs = await githubApiPages({
    path: `/repos/${repo}/actions/runs?head_sha=${head}`,
    key: 'workflow_runs',
  }) as {
    id: number
    check_suite_id: number
    head_sha: string
    head_branch: string
    head_repository?: { full_name?: string }
    pull_requests?: { number: number }[]
    run_attempt: number
    status: string
    created_at: string
    run_started_at: string | null
  }[]
  const candidates = runs.filter(run => run.status !== 'completed'
    && run.head_sha === head && run.head_branch === branch
    && !!headRepo && run.head_repository?.full_name === headRepo
    && (!run.pull_requests?.length || run.pull_requests.some(pr => String(pr.number) === number)))

  if (!candidates.length) {
    return []
  }

  const needsCheckSuites = candidates.some(run => !run.pull_requests?.length)
  const checks = (needsCheckSuites ? await githubApiPages({
    path: `/repos/${repo}/commits/${head}/check-runs?filter=latest`,
    key: 'check_runs',
  }) : []) as {
    status: string
    check_suite?: { id: number }
  }[]
  const pendingSuites = new Set(checks
    .filter(check => check.status !== 'completed')
    .map(check => check.check_suite?.id))

  return candidates
    .filter(run => run.pull_requests?.length || pendingSuites.has(run.check_suite_id))
    .map(run => {
      const workflow: PendingWorkflow = {
        id: `${run.id}:${run.run_attempt}`,
        status: run.status,
      }

      if (run.run_started_at && Number.isFinite(Date.parse(run.run_started_at))) {
        workflow.since = run.run_started_at
      } else if (run.run_attempt === 1 && Number.isFinite(Date.parse(run.created_at))) {
        workflow.since = run.created_at
      }

      return workflow
    })
    .sort((
      left,
      right,
    ) => left.id.localeCompare(right.id))
}

export interface PullRequestMergeability {
  base: string
  conflicts?: boolean
  author: unknown
}

interface Review {
  state?: unknown
  user?: { login?: unknown }
  submitted_at?: unknown
}

function reviewersRequestingChanges({
  reviews,
  author,
}: {
  reviews: (Review | null)[]
  author: unknown
}): string[] {
  const latest = new Map<string, {
    submittedAt: string
    requestsChanges: boolean
  }>()

  for (const review of reviews) {
    if (review === null) {
      throw new Error('GitHub pull request reviews are unreadable')
    }

    const login = review.user?.login
    const submittedAt = review.submitted_at

    if (typeof login !== 'string' || login === author || typeof submittedAt !== 'string') {
      continue
    }

    const requestsChanges = review.state === 'CHANGES_REQUESTED'

    if (!requestsChanges && review.state !== 'APPROVED' && review.state !== 'DISMISSED') {
      continue
    }

    const seen = latest.get(login)

    if (!seen || submittedAt >= seen.submittedAt) {
      latest.set(
        login,
        {
          submittedAt,
          requestsChanges,
        },
      )
    }
  }

  return [...latest].filter(([
    , review,
  ]) => review.requestsChanges)
    .map(([login]) => login)
    .sort()
}

export async function pullRequestChangeRequests({
  url,
  author,
}: {
  url: string
  author: unknown
}): Promise<string[]> {
  const pr = pullRequestRef({ url })

  if (!pr) {
    throw new Error(`not a GitHub pull request: ${url}`)
  }

  // One page holds 100 reviews; a pull request with more would need --paginate.
  const reviews = await githubApi({ args: [`/repos/${pr.repo}/pulls/${pr.number}/reviews?per_page=100`] })

  if (!Array.isArray(reviews)) {
    throw new Error('GitHub pull request reviews are unreadable')
  }

  return reviewersRequestingChanges({
    reviews: reviews as (Review | null)[],
    author,
  })
}

// Merges with a merge commit, so every commit of the pull request stays on the base branch.
export async function mergePullRequest({
  url,
  head,
}: {
  url: string
  head?: string
}): Promise<void> {
  const pr = pullRequestRef({ url })

  if (!pr) {
    throw new Error(`not a GitHub pull request: ${url}`)
  }

  if (typeof head !== 'string' || !/^[a-f0-9]{40,64}$/.test(head)) {
    throw new Error('a verified head is required')
  }

  try {
    await githubApi({
      args: [
        'PUT',
        `/repos/${pr.repo}/pulls/${pr.number}/merge`,
        '--field',
        `sha=${head}`,
        '--field',
        'merge_method=merge',
      ],
    })
  } catch (error) {
    const output = (error as Error & {
      stdout?: string
      stderr?: string
    })
    const message = `${output.stdout || ''}\n${output.stderr || ''}`
    const rejected = /HTTP (?:400|401|403|404|405|409|422)\b/.test(message)
      || /^code: (?:FORBIDDEN|AUTH_REQUIRED|NOT_FOUND|VALIDATION_ERROR|GH_NOT_INSTALLED)$/m.test(message)

    if (rejected) {
      throw new MergeRejectedError((error as Error).message)
    }

    throw error
  }
}
