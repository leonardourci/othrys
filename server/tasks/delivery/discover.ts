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

  for (const card of discoverableTasks({ state })) {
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

    const cwd = copy.path
    const worktree = await git({
      cwd,
      args: [
        'rev-parse',
        '--is-inside-work-tree',
        '--show-prefix',
      ],
    })

    if (!worktree.ok || worktree.out !== 'true') {
      continue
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
      continue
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
    const observedBranches = new Set([
      copy.branch,
      head.ok ? head.out : undefined,
    ])

    for (const branch of observedBranches) {
      if (!branch) {
        continue
      }

      const found = {
        repository,
        branch,
      }

      if (!active()) {
        return
      }

      const kept = await withWriter({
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
              data: found,
            },
          })

          return true
        },
      })

      if (!kept) {
        break
      }

      if (!active()) {
        return
      }

      let requests: ReturnType<typeof parseLink>[]

      try {
        const [
          owner,
          repo,
        ] = repository.split('/')
        const response = await githubApi({
          args: [
            'POST',
            'graphql',
            '--field',
            `query=query($owner:String!,$repo:String!,$branch:String!){repository(owner:$owner,name:$repo){pullRequests(first:${DISCOVERY_LIMIT},headRefName:$branch,states:[OPEN,CLOSED,MERGED],orderBy:{field:CREATED_AT,direction:DESC}){nodes{url headRepository{nameWithOwner}}}}}`,
            '--field',
            `owner=${owner}`,
            '--field',
            `repo=${repo}`,
            '--field',
            `branch=${branch}`,
          ],
        }) as { data?: { repository?: { pullRequests?: { nodes?: unknown } } } }
        const output = response?.data?.repository?.pullRequests?.nodes

        if (!Array.isArray(output)) {
          throw new Error('Expected a pull request list')
        }

        requests = []

        for (const request of output) {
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
      } catch (error) {
        log({
          level: 'warn',
          operation: 'follow.discover',
          titanId,
          taskId: card.id,
          error,
        })
        continue
      }

      if (!active()) {
        return
      }

      for (const request of requests) {
        await withWriter({
          titanId,
          fn: ({ writer }) => {
            const current = writer.state.cards[card.id]

            if (!current || !hasDiscoveryCopy({
              card: current,
              copy,
            })
              || current.links.some(link => link.url === request.url)) {
              return
            }

            applyDecision({
              writer,
              decision: decideLink({
                state: writer.state,
                ref: card.id,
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
  }
}
