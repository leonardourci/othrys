#!/usr/bin/env node
// GitHub's answers for the fake gh: reads each pull request from $OTHRYS_FAKE_GITHUB/<owner>/<repo>/<n>.json and logs every call.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, watch, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeRecord } from './write-record.ts'

const args = process.argv.slice(2)
const root = process.env.OTHRYS_FAKE_GITHUB
appendFileSync(
  join(
    root,
    'calls.jsonl',
  ),
  `${JSON.stringify(args)}\n`,
)

if (args.includes('-f') || args.includes('--method')) {
  console.log('error: unsupported gh option\ncode: USAGE')
  process.exit(2)
}

const notFound = ({ number }) => {
  console.log(`error: "Item #${number} does not exist in this repository"\ncode: NOT_FOUND`)
  process.exit(1)
}

const payload = ({ value }) => console.log(`payload: ${JSON.stringify(JSON.stringify(value))}`)
const read = ({ file }) => JSON.parse(readFileSync(
  file,
  'utf8',
))
const readPullRequests = ({ folder }) => readdirSync(folder)
  .filter(file => /^\d+\.json$/.test(file))
  .map(file => read({
    file: join(
      folder,
      file,
    ),
  }))

const apiPage = ({
  items,
  route,
}) => {
  const query = new URLSearchParams(route.split('?')[1])
  const size = Number(query.get('per_page') ?? 100)
  const first = (Number(query.get('page') ?? 1) - 1) * size

  return items.slice(
    first,
    first + size,
  )
}

const releaseRead = ({
  all,
  which,
  route,
}) => {
  if (which === 'latest') {
    return all[0]
  }

  if (which?.startsWith('tags/')) {
    return all.find(release => `tags/${release.tag_name}` === which)
  }

  return apiPage({
    items: all,
    route,
  })
}

const readablePullRequest = ({
  repo,
  number,
  args,
}) => {
  const file = join(
    root,
    repo ?? '',
    `${number}.json`,
  )

  if (!repo || !existsSync(file)) {
    notFound({ number })
  }

  const pr = read({ file })

  if (pr.state === 'missing') {
    notFound({ number })
  }

  if (pr.unreadable) {
    appendFileSync(
      join(
        root,
        'failed-reads.jsonl',
      ),
      JSON.stringify(args) + '\n',
    )
    console.log('error: "gh is not authenticated"\ncode: AUTH_REQUIRED')
    process.exit(1)
  }

  return {
    file,
    pr,
  }
}

const checkStateCounts = ({ checks }) => {
  const count = ({ word }) => Number(new RegExp(`(\\d+) ${word}`).exec(checks)?.[1] ?? 0)
  const passed = count({ word: 'passed' })
  const failed = count({ word: 'failed' })
  const skipped = count({ word: 'skipped' })
  const cancelled = count({ word: 'cancelled' })
  const running = Math.max(
    0,
    count({ word: 'total' }) - passed - failed - skipped - cancelled,
  )

  return [
    {
      state: 'SUCCESS',
      count: passed,
    },
    {
      state: 'FAILURE',
      count: failed,
    },
    {
      state: 'SKIPPED',
      count: skipped,
    },
    {
      state: 'CANCELLED',
      count: cancelled,
    },
    {
      state: 'IN_PROGRESS',
      count: running,
    },
  ]
}

const workflowRun = ({ id }) => ({
  workflowRun: {
    databaseId: id,
    workflow: { databaseId: 1 },
  },
})

const mergeableState = ({ pr }) => {
  if (pr.state !== 'open' || pr.conflicts === null) {
    return 'UNKNOWN'
  }

  return pr.conflicts ? 'CONFLICTING' : 'MERGEABLE'
}

const HEAD = 'a'.repeat(40)
const MERGE = 'b'.repeat(40)
const READ_GATE_BOUND_MS = 20_000

const waitForGate = async ({
  gate,
  value,
}) => new Promise((
  resolve,
  reject,
) => {
  const timer = setTimeout(
    () => {
      watcher.close()
      unlinkSync(`${gate}.ready`)
      reject(new Error('GitHub read gate was not released'))
    },
    READ_GATE_BOUND_MS,
  )
  const watcher = watch(
    gate,
    () => {
      if (!existsSync(gate)) {
        watcher.close()
        clearTimeout(timer)
        unlinkSync(`${gate}.ready`)
        resolve()
      }
    },
  )
  writeRecord({
    file: `${gate}.ready`,
    content: value,
  })
})

const NOTES = 'changelog/next/'
const sha = ({ value }) => createHash('sha1').update(JSON.stringify(value))
  .digest('hex')

function gitData({
  repo,
  ref,
  kind,
  sha: object,
  branch,
}) {
  const objects = join(
    root,
    repo,
    'git',
  )
  const folders = ({ path }) => readdirSync(
    path,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory())
    .map(entry => entry.name)
  const requests = folders({ path: root })
    .flatMap(owner => folders({
      path: join(
        root,
        owner,
      ),
    }).map(name => `${owner}/${name}`))
    .flatMap(base => readdirSync(join(
      root,
      base,
    )).filter(file => /^\d+\.json$/.test(file))
      .map(file => {
        const path = join(
          root,
          base,
          file,
        )
        const pr = read({ file: path })

        return {
          file: path,
          route: `/repos/${base}/pulls/${file.slice(
            0,
            -5,
          )}`,
          headRepo: pr.headRepo ?? base,
          pr,
        }
      }))
  const body = args.includes('--input') ? JSON.parse(readFileSync(
    0,
    'utf8',
  )) : undefined

  if (ref) {
    const notes = requests.find(({
      headRepo,
      pr,
    }) => headRepo === repo && (pr.head ?? HEAD) === ref)?.pr.notes

    if (!notes) {
      console.log('error: HTTP 404: Not Found\ncode: NOT_FOUND')
      process.exit(1)
    }

    payload({
      value: notes.map(name => ({
        name,
        path: `${NOTES}${name}`,
        sha: sha({ value: name }),
        type: 'file',
      })),
    })

    return
  }

  if (kind === 'commits' && object) {
    payload({
      value: {
        sha: object,
        tree: { sha: sha({ value: `tree ${object}` }) },
      },
    })

    return
  }

  if (kind) {
    const created = sha({ value: body })
    mkdirSync(
      objects,
      { recursive: true },
    )
    writeRecord({
      file: join(
        objects,
        `${created}.json`,
      ),
      content: JSON.stringify(body),
    })
    payload({ value: { sha: created } })

    return
  }

  const request = requests.find(({
    headRepo,
    pr,
  }) => headRepo === repo && (pr.branch ?? 'feature') === branch)

  if (!request) {
    console.log('error: HTTP 404: Not Found\ncode: NOT_FOUND')
    process.exit(1)
  }

  const {
    file,
    route,
    pr,
  } = request

  if (pr.refUpdateError) {
    console.log(pr.refUpdateError)
    process.exit(1)
  }

  const commit = read({
    file: join(
      objects,
      `${body.sha}.json`,
    ),
  })

  if (body.force !== false || commit.parents[0] !== (pr.head ?? HEAD)) {
    console.log('error: HTTP 422: Update is not a fast forward\ncode: VALIDATION_ERROR')
    process.exit(1)
  }

  const { tree } = read({
    file: join(
      objects,
      `${commit.tree}.json`,
    ),
  })
  const removed = tree.filter(entry => entry.sha === null).map(entry => entry.path)
  const added = tree.filter(entry => entry.sha !== null).map(entry => basename(entry.path))
  writeRecord({
    file,
    content: JSON.stringify({
      ...pr,
      head: body.sha,
      notes: [
        ...pr.notes.filter(name => !removed.includes(`${NOTES}${name}`)),
        ...added,
      ],
      timingChecks: (pr.checksAfterPush ?? []).map(run => ({
        ...run,
        head_sha: body.sha,
      })),
      statuses: pr.statusesAfterPush,
      holdAfterPush: undefined,
    }),
  })

  if (pr.holdAfterPush) {
    writeRecord({
      file: join(
        root,
        'pull-read-gate.json',
      ),
      content: JSON.stringify({ route }),
    })
  }

  payload({ value: { object: { sha: body.sha } } })
}

const loseAnswer = ({ lostAnswer }) => {
  if (lostAnswer.error) {
    console.log(lostAnswer.error)
    process.exit(1)
  }

  process.kill(
    process.pid,
    'SIGKILL',
  )
}

if (args[0] === 'api') {
  const query = args.find(arg => arg.startsWith('query=')) ?? ''
  const route = args.find(arg => arg.startsWith('/'))
  const pulls = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)(\/merge|\/reviews)?(?:\?.*)?$/.exec(route ?? '')
  const repository = /owner:\s*"([^"]+)",name:\s*"([^"]+)"/.exec(query)
  const routeRepo = route?.match(/^\/repos\/([^/]+\/[^/]+)/)?.[1]
  const queryOwner = args.find(arg => arg.startsWith('owner='))?.slice(6)
  const queryName = args.find(arg => arg.startsWith('repo='))?.slice(5)
  const queryRepo = repository ? `${repository[1]}/${repository[2]}` : queryOwner && queryName ? `${queryOwner}/${queryName}` : undefined
  const repo = routeRepo ?? queryRepo
  const evidenceFile = repo ? join(
    root,
    repo,
    'evidence.json',
  ) : undefined
  const evidence = evidenceFile && existsSync(evidenceFile) ? read({ file: evidenceFile }) : {}
  const queued = /pullRequest\(number:(\d+)\)/.exec(query)
  const releases = /^\/repos\/([^/]+\/[^/]+)\/releases(?:\/(latest|tags\/[^/?]+))?(?:\?.*)?$/.exec(route ?? '')

  if (releases) {
    const all = read({
      file: join(
        root,
        releases[1],
        'releases.json',
      ),
    })
    const release = releaseRead({
      all,
      which: releases[2],
      route,
    })

    if (release === undefined) {
      console.log('error: HTTP 404: Not Found\ncode: NOT_FOUND')
      process.exit(1)
    }

    payload({ value: release })
    process.exit(0)
  }

  const git = /^\/repos\/[^/]+\/[^/]+\/(?:contents\/changelog\/next\?ref=(\w+)|git\/(commits|trees)(?:\/(\w+))?|git\/refs\/heads\/(.+))$/.exec(route ?? '')

  if (git) {
    gitData({
      repo,
      ref: git[1],
      kind: git[2],
      sha: git[3],
      branch: git[4],
    })
    process.exit(0)
  }

  if (pulls) {
    const file = join(
      root,
      pulls[1],
      `${pulls[2]}.json`,
    )

    if (!existsSync(file)) {
      notFound({ number: pulls[2] })
    }

    const pr = read({ file })
    const head = pr.head ?? HEAD

    if (pulls[3] === '/reviews') {
      if (pr.reviewsError) {
        console.log('error: HTTP 503: Reviews unavailable')
        process.exit(1)
      }

      payload({
        value: (pr.reviews ?? []).map(review => ({
          user: { login: review.user },
          state: review.state,
          submitted_at: review.at,
        })),
      })
    } else if (pulls[3]) {
      const sha = args.find(arg => arg.startsWith('sha='))?.slice(4)

      if (sha !== head) {
        console.log('error: HTTP 409: Head branch was modified')
        process.exit(1)
      }

      if (pr.mergeBehavior === 'rejected') {
        console.log('error: HTTP 405: Pull request cannot be merged')
        process.exit(1)
      }

      const { lostAnswer } = pr

      if (!lostAnswer || lostAnswer.merged) {
        pr.merges = (pr.merges ?? 0) + 1

        if (pr.mergeBehavior === 'queued') {
          pr.queued = true
        } else {
          pr.state = 'merged'
        }

        writeRecord({
          file,
          content: JSON.stringify(pr),
        })
      }

      if (lostAnswer?.held) {
        const gate = join(
          root,
          'merge-gate.json',
        )
        writeRecord({
          file: gate,
          content: JSON.stringify({ route }),
        })
        await waitForGate({
          gate,
          value: route,
        })
      }

      if (lostAnswer) {
        loseAnswer({ lostAnswer })
      }

      payload({
        value: {
          merged: pr.state === 'merged',
          sha: pr.state === 'merged' ? MERGE : null,
        },
      })
    } else {
      const gate = join(
        root,
        'pull-read-gate.json',
      )

      if (existsSync(gate) && read({ file: gate }).route === route && !existsSync(`${gate}.ready`)) {
        await waitForGate({
          gate,
          value: route,
        })
      }

      const merged = pr.state === 'merged'
      payload({
        value: {
          html_url: pr.url ?? `https://github.com/${pulls[1]}/pull/${pulls[2]}`,
          head: {
            sha: head,
            ref: pr.branch ?? 'feature',
            repo: { full_name: pr.headRepo ?? pulls[1] },
          },
          base: { ref: pr.base ?? 'main' },
          user: { login: 'author' },
          mergeable: pr.state === 'open' && pr.conflicts !== null ? !pr.conflicts : null,
          merged,
          merged_at: merged ? pr.mergedAt ?? null : null,
          merge_commit_sha: merged ? pr.mergeCommit ?? MERGE : null,
          state: pr.state === 'open' ? 'open' : 'closed',
          draft: Boolean(pr.draft),
          title: pr.title ?? `Pull request ${pulls[2]}`,
          body: pr.body ?? '',
        },
      })
    }
  } else if (query.includes('markPullRequestReadyForReview')) {
    const [
      owner,
      name,
      number,
    ] = args.find(arg => arg.startsWith('id=')).slice(3)
      .split('/')
    const file = join(
      root,
      owner,
      name,
      `${number}.json`,
    )
    writeRecord({
      file,
      content: JSON.stringify({
        ...read({ file }),
        draft: false,
      }),
    })
    payload({ value: { data: {} } })
  } else if (args.includes('graphql') && query.includes('issues(')) {
    payload({
      value: {
        data: {
          repository: read({
            file: join(
              root,
              repo,
              'repo-state.json',
            ),
          }),
        },
      },
    })
  } else if (args.includes('graphql') && query.includes('statusCheckRollup')) {
    const number = args.find(arg => arg.startsWith('number='))?.slice(7)
    const {
      file,
      pr,
    } = readablePullRequest({
      repo,
      number,
      args,
    })
    const route = `/repos/${repo}/pulls/${number}`
    const gate = join(
      root,
      'pull-read-gate.json',
    )

    if (existsSync(gate) && read({ file: gate }).route === route && !existsSync(`${gate}.ready`)) {
      await waitForGate({
        gate,
        value: route,
      })
    }

    const head = pr.head ?? HEAD

    if (pr.pushAfterView) {
      writeRecord({
        file,
        content: JSON.stringify({
          ...pr,
          ...pr.pushAfterView,
          pushAfterView: pr.pushAfterView.repeat
            ? {
              head: pr.head,
              repeat: true,
            }
            : undefined,
        }),
      })
    }

    payload({
      value: {
        data: {
          repository: {
            defaultBranchRef: { name: 'main' },
            pullRequest: {
              id: `${repo}/${number}`,
              url: pr.url ?? `https://github.com/${repo}/pull/${number}`,
              title: pr.title ?? `Pull request ${number}`,
              state: String(pr.state).toUpperCase(),
              isDraft: Boolean(pr.draft),
              mergeable: mergeableState({ pr }),
              baseRefName: pr.base ?? 'main',
              headRefName: pr.branch ?? 'feature',
              headRefOid: pr.pushAfterView?.head ?? head,
              headRepository: { nameWithOwner: repo },
              author: { login: 'author' },
              comments: { totalCount: pr.comments ?? 0 },
              reviews: { totalCount: pr.reviews?.length ?? 0 },
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: head,
                      checkSuites: { nodes: (pr.runs ?? []).map(id => workflowRun({ id })) },
                      statusCheckRollup: {
                        contexts: {
                          nodes: (pr.cancelled ?? []).map(({
                            check,
                            run,
                            note,
                          }) => ({
                            databaseId: check,
                            conclusion: 'CANCELLED',
                            checkSuite: workflowRun({ id: run }),
                            annotations: { nodes: [{ message: note }] },
                          })),
                          checkRunCountsByState: checkStateCounts({ checks: pr.checks ?? '' }),
                          statusContextCountsByState: [],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    })
  } else if (args.includes('graphql') && queued) {
    if (!repo) {
      notFound({ number: queued[1] })
    }

    const file = join(
      root,
      repo,
      `${queued[1]}.json`,
    )
    const {
      queued: isQueued,
      queueError,
    } = read({ file })

    if (queueError) {
      console.log(queueError)
      process.exit(1)
    }

    const isInMergeQueue = Boolean(isQueued)
    payload({ value: { data: { repository: { pullRequest: { isInMergeQueue } } } } })
  } else if (args.includes('graphql') && !query.includes('pullRequests(')) {
    const branchProtectionRule = evidence.classicRule ?? null
    payload({ value: { data: { repository: { ref: { branchProtectionRule } } } } })
  } else if (route?.includes('/rules/branches/')) {
    if (evidence.rulesError) {
      console.log(evidence.rulesError)
      process.exit(1)
    }

    payload({ value: evidence.rules ?? [] })
  } else if (route?.includes('/actions/runs?')) {
    const sha = new URLSearchParams(route.split('?')[1]).get('head_sha')
    const folder = join(
      root,
      repo,
    )
    const requests = readPullRequests({ folder })

    if (requests.some(pr => pr.head === sha && pr.actionsError)) {
      notFound({ number: sha })
    }

    const runs = requests.flatMap(pr => (pr.runs ?? []).filter(run => run.head_sha === sha))

    for (const name of readdirSync(folder).filter(entry => /^\d+\.json$/.test(entry))) {
      const file = join(
        folder,
        name,
      )
      const pr = read({ file })

      if (pr.head === sha && pr.afterRuns) {
        writeRecord({
          file,
          content: JSON.stringify({
            ...pr,
            ...pr.afterRuns,
            afterRuns: undefined,
          }),
        })
      }
    }

    payload({
      value: {
        workflow_runs: apiPage({
          items: runs,
          route,
        }),
      },
    })
  } else if (route?.includes('/check-runs?filter=latest')) {
    const sha = route.split('/').at(-2)
    const folder = join(
      root,
      repo,
    )
    const timing = readPullRequests({ folder })
      .filter(pr => pr.head === sha && pr.timingChecks !== undefined)

    if (timing.some(pr => pr.timingChecksError)) {
      notFound({ number: sha })
    }

    const checkRuns = timing.length
      ? timing.flatMap(pr => pr.timingChecks)
      : evidence.checkRuns ?? []
    payload({
      value: {
        check_runs: apiPage({
          items: checkRuns,
          route,
        }),
      },
    })
  } else if (route?.includes('/check-runs')) {
    payload({ value: { check_runs: evidence.checkRuns ?? [] } })
  } else if (route?.includes('/statuses')) {
    const sha = route.split('/').at(-1)
      .split('?')[0]
    const folder = join(
      root,
      repo,
    )
    payload({
      value: apiPage({
        items: readPullRequests({ folder }).filter(pr => pr.head === sha)
          .flatMap(pr => pr.statuses ?? []),
        route,
      }),
    })
  } else if (route?.match(/^\/repos\/[^/]+\/[^/]+\/pulls$/) || (args.includes('graphql') && query.includes('pullRequests('))) {
    const graphql = args.includes('graphql')
    const head = args.find(arg => arg.startsWith('head='))?.slice(5)
    const owner = head?.split(':')[0]
    const asked = graphql
      ? args.filter(arg => /^b\d+=/.test(arg)).map(arg => ({
        alias: arg.slice(
          0,
          arg.indexOf('='),
        ),
        branch: arg.slice(arg.indexOf('=') + 1),
      }))
      : [
        {
          alias: '',
          branch: head?.split(':').slice(1)
            .join(':'),
        },
      ]
    const gate = join(
      root,
      'discovery-gate.json',
    )
    const folder = join(
      root,
      repo,
    )
    const malformed = join(
      root,
      'malformed-discovery',
    )
    const [
      repositoryOwner,
      repositoryName,
    ] = repo.split('/')

    const branchRequests = async ({ branch }) => {
      if (existsSync(gate) && read({ file: gate }).branch === branch) {
        await waitForGate({
          gate,
          value: branch,
        })
      }

      if (existsSync(malformed) && read({ file: malformed }).branch === branch) {
        writeRecord({
          file: `${malformed}.read`,
          content: branch,
        })

        return [null]
      }

      return existsSync(folder) ? readdirSync(folder).filter(name => /^\d+\.json$/.test(name))
        .flatMap(name => {
          const request = read({
            file: join(
              folder,
              name,
            ),
          })
          const sourceOwner = request.sourceOwner ?? repositoryOwner

          if (request.branch !== branch || (owner && sourceOwner !== owner)) {
            return []
          }

          const number = name.slice(
            0,
            -5,
          )
          const url = `https://github.com/${repo}/pull/${number}`
          const headRepository = { nameWithOwner: `${sourceOwner}/${repositoryName}` }

          return [
            graphql ? {
              url,
              headRepository,
            } : { html_url: url },
          ]
        }) : []
    }

    const answers = {}

    for (const {
      alias,
      branch,
    } of asked) {
      answers[alias] = { nodes: await branchRequests({ branch }) }
    }

    payload({
      value: graphql ? { data: { repository: answers } } : answers[''].nodes,
    })
  } else {
    console.log('error: unsupported fake GitHub request\ncode: NOT_FOUND')
    process.exit(1)
  }
} else {
  console.log(`error: unsupported fake gh command: ${args.join(' ')}\ncode: USAGE`)
  process.exit(1)
}
