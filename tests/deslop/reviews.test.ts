// Runs for: apps/server/deslop, apps/server/github, apps/server/tasks/delivery, apps/server/tasks/state-file.ts
// Holds: what Othrys reads from deslop's run and review files: the lines in a task's state.md, and the notice when a merged version was not reviewed. The files have the shape that deslop wrote in real runs.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { deslopRun, endedProcess } from '../setup/deslop.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, editSettings } from '../setup/settings-file.ts'
import { taskStateText } from '../setup/task-folder.ts'
import { git } from '../setup/upgrade.ts'

const REVIEWED = 'a'.repeat(40)
const ELSEWHERE = 'b'.repeat(40)
const NEWER = 'c'.repeat(40)
const ORIGIN = 'https://github.com/o/shop.git'
const github = join(
  process.env.TMPDIR!,
  'github',
)
let othrys: Othrys

beforeAll(async () => {
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys({ stallDelay: 1000 })
})

const pullRequest = ({
  number,
  head,
  statuses = [],
}: {
  number: number
  head: string
  statuses?: {
    context: string
    state: string
  }[]
}) => {
  writeRecord({
    file: join(
      github,
      'o',
      'shop',
      `${number}.json`,
    ),
    content: JSON.stringify({
      state: 'open',
      title: `Change ${number}`,
      head,
      statuses,
      checks: '1 passed, 0 failed, 1 total',
      mergeBehavior: 'queued',
    }),
  })

  return `https://github.com/o/shop/pull/${number}`
}

const startedTask = async ({
  titan,
  project,
}: {
  titan: Titan
  project: string
}) => {
  const path = await createProject({
    titan,
    landing: 'pr',
    name: project,
  })

  for (const [
    key,
    value,
  ] of [
      [
        `url.${path}.git.insteadOf`,
        ORIGIN,
      ],
      [
        'remote.origin.url',
        ORIGIN,
      ],
    ] as const) {
    git({
      cwd: path,
      args: [
        'config',
        key,
        value,
      ],
    })
  }

  editSettings({
    change: ({ document }) => {
      document.projects[columnOf({ path })!]!.github = ['o/shop']
    },
  })
  const { card } = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      'Add the cart',
      '--project',
      project,
    ],
  })
  await titan.owner({
    args: [
      'task',
      'start',
      card.id,
    ],
  })
  const { copy } = (await titan.owner({
    args: [
      'task',
      'show',
      card.id,
      '--full',
    ],
  })).task

  return {
    id: card.id as string,
    project: path,
    checkout: copy.path as string,
    branch: copy.branch as string,
  }
}

const link = ({
  titan,
  task,
  url,
}: {
  titan: Titan
  task: string
  url: string
}) => titan.owner({
  args: [
    'link',
    task,
    '--url',
    url,
  ],
})

const reviewLines = ({ task }: { task: string }) =>
  taskStateText({ task }).split('\n')
    .filter(line => line.startsWith('- deslop on '))

const stateSays = async ({
  task,
  lines,
}: {
  task: string
  lines: string[]
}) => {
  const expected = lines.map(line => `- ${line}`)

  try {
    await until({
      what: 'state.md to say where the reviews stand',
      check: () => reviewLines({ task }).join('\n') === expected.join('\n'),
    })
  } finally {
    expect(reviewLines({ task })).toEqual(expected)
  }
}

test(
  'state.md follows the newest review of each branch of the task, and says when the pull request moved on',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'follows',
    })
    deslopRun({
      checkout,
      branch: 'another/task-that-had-this-copy',
      kind: 'failed',
      head: REVIEWED,
    })
    deslopRun({
      checkout,
      branch,
      kind: 'failed',
      head: REVIEWED,
      startedAt: '2026-12-01T10:00:00.000Z',
    })
    const { id: run } = deslopRun({
      checkout,
      branch,
      kind: 'running',
    })
    await stateSays({
      task: id,
      lines: [`deslop on ${branch}: running since 2099-01-01T10:00:00.000Z, step checks`],
    })

    const second = join(
      tempFolderPath({ task: id }),
      'second',
    )
    const failed = deslopRun({
      checkout: second,
      branch: 'the-second-pull-request',
      kind: 'failed',
      head: ELSEWHERE,
      startedAt: '2026-12-02T10:00:00.000Z',
    })
    const failedLine = `deslop on the-second-pull-request: failed at bbbbbbb, step check-fix 1: tests. Details: ${failed.record}`
    const url = pullRequest({
      number: 21,
      head: REVIEWED,
    })
    await link({
      titan,
      task: id,
      url,
    })
    const { questions } = deslopRun({
      checkout,
      branch,
      kind: 'asking',
      id: run,
      head: REVIEWED,
      number: 21,
    })
    await stateSays({
      task: id,
      lines: [
        `deslop on ${url}: passed at aaaaaaa, the newest version, 5 open questions (2 blocking): ${questions}`,
        failedLine,
      ],
    })

    pullRequest({
      number: 21,
      head: NEWER,
    })
    await stateSays({
      task: id,
      lines: [
        `deslop on ${url}: passed at aaaaaaa, but the pull request is at ccccccc, 5 open questions (2 blocking): ${questions}`,
        failedLine,
      ],
    })
  },
)

test(
  'a run that still says running is stopped once its process is gone, also when another program has its number now',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'gone',
    })
    const inTempFolder = ({ name }: { name: string }) => join(
      tempFolderPath({ task: id }),
      name,
    )
    deslopRun({
      checkout,
      branch,
      kind: 'running',
      pid: endedProcess(),
      startedAt: '2099-01-03T10:00:00.000Z',
    })
    deslopRun({
      checkout: inTempFolder({ name: 'alive' }),
      branch: 'still-alive',
      kind: 'running',
      startedAt: '2099-01-02T10:00:00.000Z',
    })
    deslopRun({
      checkout: inTempFolder({ name: 'reused' }),
      branch: 'number-used-again',
      kind: 'running',
      startedAt: '2020-01-01T10:00:00.000Z',
    })
    await stateSays({
      task: id,
      lines: [
        `deslop on ${branch}: stopped at step checks, its process is gone`,
        'deslop on still-alive: running since 2099-01-02T10:00:00.000Z, step checks',
        'deslop on number-used-again: stopped at step checks, its process is gone',
      ],
    })
  },
)

test(
  'a merge names the version deslop reviewed when it is not the one that merges, and goes on',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      project,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'merges',
    })

    const mergeSays = async ({ url }: { url: string }) => {
      await link({
        titan,
        task: id,
        url,
      })
      const answer = await titan.owner({
        args: [
          'task',
          'merge',
          id,
          '--url',
          url,
        ],
      })
      expect(answer.merge).toBe('queued')

      return ((answer.notices ?? []) as { reason: string }[])
        .map(({ reason }) => reason)
        .filter(reason => reason.includes('deslop'))
    }

    expect(await mergeSays({
      url: pullRequest({
        number: 31,
        head: '1'.repeat(40),
      }),
    })).toEqual([])

    writeFileSync(
      join(
        project,
        'deslop.config.json',
      ),
      '{}',
    )
    expect(await mergeSays({
      url: pullRequest({
        number: 32,
        head: '2'.repeat(40),
      }),
    })).toEqual(['deslop has not passed this version, 2222222'])
    expect(await mergeSays({
      url: pullRequest({
        number: 33,
        head: '3'.repeat(40),
        statuses: [
          {
            context: 'deslop',
            state: 'success',
          },
        ],
      }),
    })).toEqual([])

    const marked = git({
      cwd: checkout,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'notes',
        '--ref=deslop',
        'add',
        '-m',
        JSON.stringify({
          version: 1,
          verdict: 'passed',
          head: marked,
        }),
      ],
    })
    expect(await mergeSays({
      url: pullRequest({
        number: 34,
        head: marked,
      }),
    })).toEqual([])

    deslopRun({
      checkout,
      branch,
      kind: 'passed',
      head: REVIEWED,
      number: 35,
    })
    await stateSays({
      task: id,
      lines: [`deslop on ${branch}: passed at aaaaaaa`],
    })
    expect(await mergeSays({
      url: pullRequest({
        number: 35,
        head: NEWER,
      }),
    })).toEqual(['deslop reviewed aaaaaaa, this is ccccccc'])
  },
)
