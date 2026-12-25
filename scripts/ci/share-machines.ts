import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { githubApi, githubRefused } from '#integrations/github/api.ts'

const REPOSITORY = 'leonardourci/othrys'
const ENVIRONMENT = 'ci'
const GITHUB_FREE_CONCURRENT_JOBS = 20
const MS_PER_SECOND = 1000
const CHECK_EVERY_MS = 60_000
const REFUSED_WAIT_MS = 5 * 60_000
const MAIN_FIRST_LIMIT_MS = 4 * 60_000
const JOBS_QUERY = 'query($ids:[ID!]!){nodes(ids:$ids){... on WorkflowRun{databaseId checkSuite{checkRuns(first:50,filterBy:{checkType:LATEST}){nodes{name status}}}}}}'

export interface Run {
  id: number
  node_id: string
  name: string
  event: string
  status: string
  head_branch: string
  created_at: string
  head_repository: { full_name: string } | null
  pull_requests: {
    number: number
    base: { ref: string }
  }[]
}

interface Job {
  name: string
  status: string
}

export type Jobs = Map<number, Job[]>

export interface Decision {
  run: number
  pullRequest: number
  approve: boolean
  reason: string
}

const isBusy = ({ status }: Job) => status === 'IN_PROGRESS' || status === 'QUEUED'

function freeMachines({ jobs }: { jobs: Jobs }): number {
  const all = [...jobs.values()].flat()
  const anyInProgress = all.some(job => job.status === 'IN_PROGRESS')
  const jobsHoldingMachines = anyInProgress ? all.filter(isBusy).length : 0

  return GITHUB_FREE_CONCURRENT_JOBS - jobsHoldingMachines
}

export function mainWaits({
  runs,
  jobs,
}: {
  runs: Run[]
  jobs: Jobs
}): boolean {
  const ofMain = runs.filter(run => run.name === 'Tests' && run.event === 'push'
    && run.head_branch === 'main' && run.status !== 'completed')

  return ofMain.some(run => (jobs.get(run.id) ?? []).some(job => job.status === 'QUEUED'
    || job.name === 'Test scope' && job.status !== 'COMPLETED'))
}

const NAMED_GROUP = 0
const MAIN_GROUP = 1
const STACKED_GROUP = 2

function groupOf({
  place,
  base,
}: {
  place: number
  base: string
}): number {
  if (place >= 0) {
    return NAMED_GROUP
  }

  return base === 'main' ? MAIN_GROUP : STACKED_GROUP
}

function suffixOf({
  group,
  base,
}: {
  group: number
  base: string
}): string {
  if (group === STACKED_GROUP) {
    return ` (stacked on ${base})`
  }

  return group === NAMED_GROUP ? ' (named)' : ''
}

function inOrder({
  waiting,
  first,
}: {
  waiting: Run[]
  first: number[]
}) {
  const candidates = waiting.filter(run => run.head_repository?.full_name === REPOSITORY)
    .map(run => {
      const [pullRequest] = run.pull_requests
      const number = pullRequest?.number ?? 0
      const base = pullRequest?.base.ref ?? 'main'
      const place = first.indexOf(number)
      const group = groupOf({
        place,
        base,
      })

      return {
        run,
        number,
        base,
        group,
        place,
      }
    })

  return candidates.sort((
    a,
    b,
  ) => a.group - b.group || a.place - b.place || a.run.created_at.localeCompare(b.run.created_at))
}

export function planApprovals({
  waiting,
  jobs,
  first,
  holdForMain,
}: {
  waiting: Run[]
  jobs: Jobs
  first: number[]
  holdForMain: boolean
}): Decision[] {
  let free = freeMachines({ jobs })
  let blockedBy: number | undefined

  return inOrder({
    waiting,
    first,
  }).map(({
    run,
    number,
    base,
    group,
  }) => {
    const suffix = suffixOf({
      group,
      base,
    })
    const decide = ({
      approve,
      reason,
    }: {
      approve: boolean
      reason: string
    }): Decision => ({
      run: run.id,
      pullRequest: number,
      approve,
      reason,
    })

    if (holdForMain) {
      return decide({
        approve: false,
        reason: 'main waits for machines',
      })
    }

    if (blockedBy !== undefined) {
      return decide({
        approve: false,
        reason: `#${blockedBy} goes first${suffix}`,
      })
    }

    if (!jobs.size) {
      blockedBy = number

      return decide({
        approve: true,
        reason: `machines unclear, one run per check${suffix}`,
      })
    }

    const needed = (jobs.get(run.id) ?? []).filter(job => job.status === 'WAITING').length || 1

    if (needed > free && group !== NAMED_GROUP) {
      blockedBy = number

      return decide({
        approve: false,
        reason: `it needs ${needed} machines and ${Math.max(
          free,
          0,
        )} are free${suffix}`,
      })
    }

    free -= needed

    return decide({
      approve: true,
      reason: `${needed} machines${suffix}`,
    })
  })
}

const say = ({ text }: { text: string }) => console.log(`${new Date().toISOString()} ${text}`)

async function readRuns({ query }: { query: string }): Promise<Run[]> {
  const answer = await githubApi({ args: [`/repos/${REPOSITORY}/actions/runs?${query}`] }) as { workflow_runs: Run[] }

  return answer.workflow_runs
}

async function readJobs({ runs }: { runs: Run[] }): Promise<Jobs> {
  const ids = [...new Set(runs.filter(run => run.status !== 'completed').map(run => run.node_id))]
  const answer = await githubApi({
    args: [
      'POST',
      'graphql',
      '--field',
      `query=${JOBS_QUERY}`,
      ...ids.flatMap(id => [
        '--field',
        `ids[]=${id}`,
      ]),
    ],
  }) as {
    data: {
      nodes: ({
        databaseId?: number
        checkSuite?: { checkRuns: { nodes: Job[] } }
      } | null)[]
    }
  }

  return new Map(answer.data.nodes.flatMap(node => node?.databaseId && node.checkSuite ? [
    [
      node.databaseId,
      node.checkSuite.checkRuns.nodes,
    ],
  ] : []))
}

function namedFirst({ path }: { path?: string }): number[] {
  if (!path) {
    return []
  }

  try {
    return readFileSync(
      path,
      'utf8',
    ).split('\n')
      .map(line => Number.parseInt(
        line,
        10,
      ))
      .filter(number => number > 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return []
  }
}

async function approve({ run }: { run: number }): Promise<void> {
  const environment = await githubApi({ args: [`/repos/${REPOSITORY}/environments/${ENVIRONMENT}`] }) as { id: number }
  await githubApi({
    args: [
      'POST',
      `/repos/${REPOSITORY}/actions/runs/${run}/pending_deployments`,
      '--field',
      `environment_ids[]=${environment.id}`,
      '--field',
      'state=approved',
      '--field',
      'comment=ci',
    ],
  })
}

async function check({
  firstPath,
  apply,
  told,
  heldSince,
}: {
  firstPath?: string
  apply: boolean
  told: Map<number, string>
  heldSince?: number
}): Promise<number | undefined> {
  const waiting = await readRuns({ query: 'status=waiting&per_page=50' })

  if (!waiting.length) {
    return undefined
  }

  const recent = await readRuns({ query: 'per_page=100' })
  const jobs = await readJobs({ runs: recent.concat(waiting) }).catch(error => {
    if (githubRefused({ error })) {
      throw error
    }

    say({ text: `could not read the jobs, treating machines as unclear: ${(error as Error).message}` })

    return new Map() as Jobs
  })
  const heldFrom = mainWaits({
    runs: recent,
    jobs,
  }) ? heldSince ?? performance.now() : undefined
  const decisions = planApprovals({
    waiting,
    jobs,
    first: namedFirst({ path: firstPath }),
    holdForMain: heldFrom !== undefined && performance.now() - heldFrom < MAIN_FIRST_LIMIT_MS,
  })

  for (const decision of decisions) {
    if (decision.approve && apply) {
      await approve({ run: decision.run })
      told.delete(decision.run)
      say({ text: `approved #${decision.pullRequest}, run ${decision.run}: ${decision.reason}` })
    } else if (told.get(decision.run) !== decision.reason) {
      told.set(
        decision.run,
        decision.reason,
      )
      say({ text: `${decision.approve ? 'would approve' : 'held'} #${decision.pullRequest}: ${decision.reason}` })
    }
  }

  return heldFrom
}

async function main({ args }: { args: string[] }): Promise<void> {
  const {
    values: {
      first: firstPath,
      apply = false,
    },
  } = parseArgs({
    args,
    options: {
      first: { type: 'string' },
      apply: { type: 'boolean' },
    },
  })
  const told = new Map<number, string>()
  let heldSince: number | undefined

  do {
    let wait = CHECK_EVERY_MS

    try {
      heldSince = await check({
        firstPath,
        apply,
        told,
        heldSince,
      })
    } catch (error) {
      if (!apply) {
        throw error
      }

      wait = githubRefused({ error }) ? REFUSED_WAIT_MS : CHECK_EVERY_MS
      say({ text: `could not check: ${(error as Error).message}; next try in ${wait / MS_PER_SECOND} seconds` })
    }

    if (apply) {
      await sleep(wait)
    }
  } while (apply)
}

if (process.argv[1] === import.meta.filename) {
  await main({ args: process.argv.slice(2) })
}
