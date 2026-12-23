import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { git } from '#projects/git.ts'
import { githubRepository } from './proof.ts'
import { githubApi } from '#integrations/github/pull-request.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { liveTask } from '#tasks/select.ts'
import { decideLink, parseLink } from './links.ts'
import { applyDecision } from '#core/decision.ts'
import { workingTask, IDLE_FOLLOW_MULTIPLIER } from './follow-schedule.ts'
import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { log } from '#core/diagnostics.ts'
import { doneSince } from './model.ts'

const DISCOVERY_LIMIT = 100
// Branches of one repository asked about in a single GitHub request, one aliased field each.
const BRANCHES_PER_REQUEST = 20
const PULL_REQUEST_FIELDS = `first:${DISCOVERY_LIMIT},states:[OPEN,CLOSED,MERGED],orderBy:{field:CREATED_AT,direction:DESC}){nodes{url headRepository{nameWithOwner}}}`

type ActiveCopy = NonNullable<Card['copy']>

interface CopyRepository {
  repository: string
  head?: string
}

interface DiscoveryBranch {
  card: Card
  copy: ActiveCopy
  repository: string
  branch: string
}

type CopyRepositories = Map<string, {
  files: string
  found?: CopyRepository
}>

// Each Titan's copies by path: the repository and checked-out branch, read again only when the copy's .git, HEAD or config file changes.
const titanCopyRepositories = new Map<string, CopyRepositories>()

function hasDiscoveryCopy({
  card,
  copy,
}: {
  card: Card | undefined
  copy: NonNullable<Card['copy']>
}): boolean {
  return Boolean(card && liveTask({ card }) && !doneSince({ card })
    && card.copy?.state === 'active' && card.copy.path === copy.path
    && card.copy.branch === copy.branch)
}

export function discoverableTasks({ state }: { state: TitanState }) {
  return Object.values(state.cards).filter(card => liveTask({ card }) && !doneSince({ card })
    && card.copy?.state === 'active')
}

export async function discoverPullRequests({
  titanId,
  interval,
  checked,
  active,
}: {
  titanId: string
  interval: number
  checked: Map<string, number>
  active(): boolean
}): Promise<void> {
  const state = loadTitan({ titanId }).state
  const tasks = discoverableTasks({ state })
  const branches: DiscoveryBranch[] = []
  const copyRepositories: CopyRepositories = titanCopyRepositories.get(titanId) ?? new Map()
  titanCopyRepositories.set(
    titanId,
    copyRepositories,
  )

  for (const path of copyRepositories.keys()) {
    if (!tasks.some(card => card.copy?.path === path)) {
      copyRepositories.delete(path)
    }
  }

  for (const card of tasks) {
    const delay = workingTask({ card }) ? interval : interval * IDLE_FOLLOW_MULTIPLIER
    const previous = checked.get(card.id)

    if (!active()) {
      return
    }

    if (previous !== undefined && Date.now() - previous < delay) {
      continue
    }

    checked.set(
      card.id,
      Date.now(),
    )
    const copy = card.copy

    if (copy?.state !== 'active') {
      continue
    }

    const found = await copyRepository({
      cwd: copy.path,
      known: copyRepositories,
    })

    if (!found) {
      continue
    }

    const observedBranches = new Set([
      copy.branch,
      found.head,
    ])

    for (const branch of observedBranches) {
      if (!branch) {
        continue
      }

      if (!active()) {
        return
      }

      const kept = await recordBranch({
        titanId,
        card,
        copy,
        repository: found.repository,
        branch,
      })

      if (!kept) {
        break
      }

      branches.push({
        card,
        copy,
        repository: found.repository,
        branch,
      })
    }
  }

  for (const batch of requestBatches({ branches })) {
    if (!active()) {
      return
    }

    const answers = await branchPullRequests({
      repository: batch[0]!.repository,
      branches: batch.map(({ branch }) => branch),
    })

    for (const found of batch) {
      if (!active()) {
        return
      }

      let requests: ReturnType<typeof parseLink>[]

      try {
        requests = pullRequestLinks({
          repository: found.repository,
          answer: answers.failure ?? answers.nodes.get(found.branch),
        })
      } catch (error) {
        log({
          level: 'warn',
          operation: 'follow.discover',
          titanId,
          taskId: found.card.id,
          error,
        })
        continue
      }

      await linkPullRequests({
        titanId,
        found,
        requests,
      })
    }
  }
}

function gitFiles({ cwd }: { cwd: string }): string | undefined {
  try {
    const dotGit = join(
      cwd,
      '.git',
    )
    const entry = statSync(dotGit)
    let gitDir = dotGit

    if (entry.isFile()) {
      // A worktree's .git file names its own git folder, whose commondir names the shared one.
      const pointer = /^gitdir: (.+)$/m.exec(readFileSync(
        dotGit,
        'utf8',
      ))?.[1]

      if (!pointer) {
        return undefined
      }

      gitDir = resolve(
        cwd,
        pointer.trim(),
      )
    }

    let commonDir = gitDir

    try {
      commonDir = resolve(
        gitDir,
        readFileSync(
          join(
            gitDir,
            'commondir',
          ),
          'utf8',
        ).trim(),
      )
    } catch {
      // A checkout's git folder is its own common folder.
    }

    return [
      entry,
      statSync(join(
        gitDir,
        'HEAD',
      )),
      statSync(join(
        commonDir,
        'config',
      )),
    ].map(stat => `${stat.ino}:${stat.size}:${stat.mtimeMs}`).join(' ')
  } catch {
    return undefined
  }
}

async function copyRepository({
  cwd,
  known,
}: {
  cwd: string
  known: CopyRepositories
}): Promise<CopyRepository | undefined> {
  const files = gitFiles({ cwd })
  const previous = known.get(cwd)

  if (files && previous?.files === files) {
    return previous.found
  }

  const found = await readCopyRepository({ cwd })

  if (files) {
    known.set(
      cwd,
      {
        files,
        found,
      },
    )
  }

  return found
}

async function readCopyRepository({ cwd }: { cwd: string }): Promise<CopyRepository | undefined> {
  const worktree = await git({
    cwd,
    args: [
      'rev-parse',
      '--is-inside-work-tree',
      '--show-prefix',
    ],
  })

  if (!worktree.ok || worktree.out !== 'true') {
    return undefined
  }

  const origin = await git({
    cwd,
    args: [
      'config',
      '--get',
      'remote.origin.url',
    ],
  })
  const repository = githubRepository({ url: origin.out })

  if (!repository) {
    return undefined
  }

  const head = await git({
    cwd,
    args: [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ],
  })

  return {
    repository,
    head: head.ok ? head.out : undefined,
  }
}

async function recordBranch({
  titanId,
  card,
  copy,
  repository,
  branch,
}: {
  titanId: string
  card: Card
  copy: ActiveCopy
  repository: string
  branch: string
}): Promise<boolean> {
  return withWriter({
    titanId,
    fn: ({ writer }) => {
      const current = writer.state.cards[card.id]

      if (!hasDiscoveryCopy({
        card: current,
        copy,
      })) {
        return false
      }

      const recorded = current.branches?.some(known => known.repository === repository
        && known.branch === branch)

      if (recorded) {
        return true
      }

      writer.append({
        event: {
          v: 1,
          id: `branch:${card.id}:${repository}:${branch}`,
          seq: writer.state.seq + 1,
          at: new Date().toISOString(),
          actor: 'othrys',
          cardId: card.id,
          type: 'task.branch',
          data: {
            repository,
            branch,
          },
        },
      })

      return true
    },
  })
}

// Groups the branches by repository, so each request asks about at most BRANCHES_PER_REQUEST of one repository.
function requestBatches({ branches }: { branches: DiscoveryBranch[] }): DiscoveryBranch[][] {
  const byRepository = new Map<string, DiscoveryBranch[]>()

  for (const found of branches) {
    byRepository.set(
      found.repository,
      [
        ...byRepository.get(found.repository) ?? [],
        found,
      ],
    )
  }

  return [...byRepository.values()].flatMap(list => {
    const names = [...new Set(list.map(({ branch }) => branch))]
    const batches: DiscoveryBranch[][] = []

    for (let at = 0; at < names.length; at += BRANCHES_PER_REQUEST) {
      const chunk = new Set(names.slice(
        at,
        at + BRANCHES_PER_REQUEST,
      ))
      batches.push(list.filter(({ branch }) => chunk.has(branch)))
    }

    return batches
  })
}

async function branchPullRequests({
  repository,
  branches,
}: {
  repository: string
  branches: string[]
}): Promise<{
  nodes: Map<string, unknown>
  failure?: Error
}> {
  const names = [...new Set(branches)]
  const [
    owner,
    repo,
  ] = repository.split('/')
  const variables = names.map((
    _,
    index,
  ) => `$b${index}:String!`).join(',')
  const fields = names.map((
    _,
    index,
  ) => `b${index}:pullRequests(headRefName:$b${index},${PULL_REQUEST_FIELDS}`).join(' ')

  try {
    const response = await githubApi({
      args: [
        'POST',
        'graphql',
        '--field',
        `query=query($owner:String!,$repo:String!,${variables}){repository(owner:$owner,name:$repo){${fields}}}`,
        '--field',
        `owner=${owner}`,
        '--field',
        `repo=${repo}`,
        ...names.flatMap((
          name,
          index,
        ) => [
          '--field',
          `b${index}=${name}`,
        ]),
      ],
    }) as { data?: { repository?: Record<string, { nodes?: unknown } | null> | null } }
    const found = response?.data?.repository

    return {
      nodes: new Map(names.map((
        name,
        index,
      ) => [
        name,
        found?.[`b${index}`]?.nodes,
      ])),
    }
  } catch (error) {
    return {
      nodes: new Map(),
      failure: error as Error,
    }
  }
}

// The branch's pull requests whose head is in the repository itself, never a fork's branch of the same name.
function pullRequestLinks({
  repository,
  answer,
}: {
  repository: string
  answer: unknown
}): ReturnType<typeof parseLink>[] {
  if (answer instanceof Error) {
    throw answer
  }

  if (!Array.isArray(answer)) {
    throw new Error('Expected a pull request list')
  }

  const requests: ReturnType<typeof parseLink>[] = []

  for (const request of answer) {
    if (!request || typeof request !== 'object' || !('url' in request)
      || typeof request.url !== 'string') {
      throw new Error('Expected a pull request URL')
    }

    const headRepository = 'headRepository' in request ? request.headRepository : undefined

    if (!headRepository || typeof headRepository !== 'object'
      || !('nameWithOwner' in headRepository) || typeof headRepository.nameWithOwner !== 'string'
      || headRepository.nameWithOwner.toLowerCase() !== repository.toLowerCase()) {
      continue
    }

    const link = parseLink({ input: { url: request.url } })

    if (link.kind !== 'github_pr') {
      throw new Error('Expected a GitHub pull request URL')
    }

    requests.push(link)
  }

  return requests
}

async function linkPullRequests({
  titanId,
  found,
  requests,
}: {
  titanId: string
  found: DiscoveryBranch
  requests: ReturnType<typeof parseLink>[]
}): Promise<void> {
  for (const request of requests) {
    await withWriter({
      titanId,
      fn: ({ writer }) => {
        const current = writer.state.cards[found.card.id]

        if (!current || !hasDiscoveryCopy({
          card: current,
          copy: found.copy,
        })
          || current.links.some(link => link.url === request.url)) {
          return
        }

        applyDecision({
          writer,
          decision: decideLink({
            state: writer.state,
            ref: found.card.id,
            url: request.url,
            link: {
              ...request,
              src: 'branch',
            },
            meta: {
              at: new Date().toISOString(),
              actor: 'othrys',
            },
          }),
        })
      },
    })
  }
}
