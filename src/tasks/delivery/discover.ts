import { git } from '#projects/git.ts'
import { githubRepository } from './proof.ts'
import { githubApi } from '#integrations/github/pull-request.ts'
import { loadTitan } from '#app/store.ts'
import { withWriter } from '#app/writer.ts'
import { liveTask } from '#tasks/select.ts'
import { decideLink, parseLink } from './links.ts'
import { applyDecision } from '#app/decision.ts'
import { workingTask, IDLE_FOLLOW_MULTIPLIER } from './follow-schedule.ts'
import type { TitanState } from '#app/model.ts'
import { log } from '#app/diagnostics.ts'
import { doneSince } from './model.ts'

const DISCOVERY_LIMIT = 100

// A task owns only the pull requests opened from its own copy's branches, so folders a worker
// merely visits, such as a scratch clone of another project, are never searched.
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
    const branches = [...card.branches ?? []]

    const origin = await git({
      cwd,
      args: [
        'config',
        '--get',
        'remote.origin.url',
      ],
    })
    let repository = githubRepository({ url: origin.out })

    if (!repository && copy.project) {
      const projectOrigin = await git({
        cwd: copy.project,
        args: [
          'config',
          '--get',
          'remote.origin.url',
        ],
      })
      repository = githubRepository({ url: projectOrigin.out })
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
      const recorded = branches.some(known => known.repository === repository
        && known.branch === branch)

      if (!repository || !branch || recorded) {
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

          if (!current || !liveTask({ card: current }) || doneSince({ card: current })) {
            return false
          }

          if (current.copy?.state !== 'active' || current.copy.path !== copy.path
            || current.copy.branch !== copy.branch) {
            return false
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

      if (kept) {
        branches.push(found)
      }
    }

    for (const {
      repository,
      branch,
    } of branches) {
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
            `query=query($owner:String!,$repo:String!,$branch:String!){repository(owner:$owner,name:$repo){pullRequests(first:${DISCOVERY_LIMIT},headRefName:$branch,states:[OPEN,CLOSED,MERGED],orderBy:{field:CREATED_AT,direction:DESC}){nodes{url}}}}`,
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

        requests = output.map(request => {
          if (!request || typeof request !== 'object' || !('url' in request)
            || typeof request.url !== 'string') {
            throw new Error('Expected a pull request URL')
          }

          const link = parseLink({ input: { url: request.url } })

          if (link.kind !== 'github_pr') {
            throw new Error('Expected a GitHub pull request URL')
          }

          return link
        })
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

            if (!current || !liveTask({ card: current }) || doneSince({ card: current })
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
