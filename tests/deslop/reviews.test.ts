// Runs for: apps/server/deslop, apps/server/github, apps/server/messages, apps/server/tasks/delivery, apps/server/tasks/state-file.ts, apps/server/workers
// Holds: what Othrys reads from deslop's run and review files: the lines in a task's state.md, the notice when a merged version was not reviewed, and the message that wakes the worker when a review ends, also when its process died while Othrys was down. The files have the shape that deslop wrote in real runs.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { createReviewReader, taskReviews } from '#deslop/task-reviews.ts'
import type { Card } from '#tasks/model.ts'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { useFakeClock } from '../setup/clock.ts'
import { deslopRun, endedProcess } from '../setup/deslop.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, editSettings } from '../setup/settings-file.ts'
import { taskStateText } from '../setup/task-folder.ts'
import { git } from '../setup/upgrade.ts'
import { workerLine } from '../setup/worker-log.ts'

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
  othrys = await startOthrys({ stallCheckDelay: 250 })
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
  origin = ORIGIN,
}: {
  titan: Titan
  project: string
  origin?: string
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
        origin,
      ],
      [
        'remote.origin.url',
        origin,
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
      `Add the cart to ${project}`,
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
  'a running review stands under its pull request, although deslop names the commit only at the end',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'running',
    })
    const url = pullRequest({
      number: 22,
      head: git({
        cwd: checkout,
        args: [
          'rev-parse',
          'HEAD',
        ],
      }),
    })
    await link({
      titan,
      task: id,
      url,
    })
    deslopRun({
      checkout,
      branch,
      kind: 'running',
    })
    await stateSays({
      task: id,
      lines: [`deslop on ${url}: running since 2099-01-01T10:00:00.000Z, step checks`],
    })
  },
)

test(
  'an open pull request without a review says so on the card of a started task only',
  async () => {
    const titan = await othrys.titan()
    const started = await startedTask({
      titan,
      project: 'unreviewed',
    })
    writeFileSync(
      join(
        started.project,
        'deslop.config.json',
      ),
      '{}',
    )
    const { card: waiting } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Add the menu',
        '--project',
        'unreviewed',
      ],
    })

    for (const [
      task,
      number,
    ] of [
        [
          waiting.id,
          31,
        ],
        [
          started.id,
          32,
        ],
      ] as const) {
      await link({
        titan,
        task,
        url: pullRequest({
          number,
          head: ELSEWHERE,
        }),
      })
    }

    const reviewsOf = ({ task }: { task: string }) =>
      othrys.home().scopes[titan.id]?.state.cards[task]?.reviews ?? []

    await until({
      what: 'the started card to say that its pull request has no review',
      check: () => reviewsOf({ task: started.id }).length > 0,
    })
    expect(reviewsOf({ task: started.id })).toEqual([
      {
        name: '#32',
        state: 'none',
      },
    ])
    expect(reviewsOf({ task: waiting.id })).toEqual([])
  },
)

test(
  'a review stays on its task after the checkout with its run file is gone',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'gone-checkout',
    })
    const line = `deslop on ${branch}: passed at aaaaaaa`
    deslopRun({
      checkout,
      branch,
      kind: 'passed',
      head: REVIEWED,
    })
    await until({
      what: 'the branch to be recorded on the task',
      check: () => taskStateText({ task: id }).includes(`branch: o/shop ${branch}`),
    })
    await stateSays({
      task: id,
      lines: [line],
    })
    rmSync(
      join(
        checkout,
        '.deslop',
      ),
      { recursive: true },
    )
    deslopRun({
      checkout: join(
        tempFolderPath({ task: id }),
        'other',
      ),
      branch: 'another-look',
      kind: 'passed',
      head: REVIEWED,
      startedAt: '2020-01-01T10:00:00.000Z',
    })
    await stateSays({
      task: id,
      lines: [
        line,
        'deslop on another-look: passed at aaaaaaa',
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

test(
  'a review that only lacks the checks of GitHub is done, not failed, also once its checkout is gone',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'not-pushed',
    })
    await workerLine({
      titan,
      key: id,
      line: 'waiting: the review of the cart',
    })
    const line = `deslop on ${branch}: review done at aaaaaaa, GitHub's checks were not`
    deslopRun({
      checkout,
      branch,
      kind: 'unchecked',
      head: REVIEWED,
    })
    await hears({
      task: id,
      text: `deslop finished its review of ${branch} at aaaaaaa, but GitHub's checks are not done on it. Nothing failed.`,
    })
    await stateSays({
      task: id,
      lines: [line],
    })
    rmSync(
      join(
        checkout,
        '.deslop',
      ),
      { recursive: true },
    )
    await oneMoreLook({
      task: id,
      name: 'another-look',
    })
    expect(reviewLines({ task: id })).toContain(`- ${line}`)
  },
)

const tempCheckout = ({
  task,
  name,
}: {
  task: string
  name: string
}) => join(
  tempFolderPath({ task }),
  name,
)

const heard = ({ task }: { task: string }) => othrys.claude.sessions
  .filter(({ env }) => env.OTHRYS_TASK === task)
  .flatMap(({ received }) => received)
  .filter(message => /deslop (?:passed|failed|stopped|finished)/.test(message))

const hears = ({
  task,
  text,
}: {
  task: string
  text: string
}) => until({
  what: `the worker to hear "${text}"`,
  check: () => heard({ task }).some(message => message.includes(text)),
})

const oneMoreLook = async ({
  task,
  name,
}: {
  task: string
  name: string
}) => {
  deslopRun({
    checkout: tempCheckout({
      task,
      name,
    }),
    branch: name,
    kind: 'passed',
    startedAt: '2020-01-01T10:00:00.000Z',
  })
  await until({
    what: `a look that found ${name}`,
    check: () => reviewLines({ task }).some(line => line.includes(name)),
  })
}

const waitingWorker = async ({
  titan,
  key,
  line,
}: {
  titan: Titan
  key: string
  line: string
}) => {
  await titan.startTask({ key })
  const { id } = await workerLine({
    titan,
    key,
    line,
  })

  return id as string
}

test(
  'a waiting worker hears once how its review ended, also when it ended while Othrys was down',
  async () => {
    const titan = await othrys.titan()
    const task = await waitingWorker({
      titan,
      key: 'waits',
      line: 'waiting: the review of the cart',
    })
    const run = {
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
    }
    const asking = deslopRun({
      ...run,
      kind: 'running',
    })
    await stateSays({
      task,
      lines: ['deslop on the-cart: running since 2099-01-01T10:00:00.000Z, step checks'],
    })
    expect(heard({ task })).toEqual([])

    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        deslopRun({
          ...run,
          kind: 'asking',
          id: asking.id,
          head: REVIEWED,
          updatedAt: '2099-01-01T11:00:00.000Z',
        })
      },
    })
    await hears({
      task,
      text: `deslop passed the-cart at aaaaaaa and asks 5 questions, 2 blocking. Answer under each \`Answer:\` in ${asking.questions}`,
    })
    await othrys.restart({ restored: titan })
    await oneMoreLook({
      task,
      name: 'look-after-restart',
    })
    expect(heard({ task })).toHaveLength(1)
  },
)

test(
  'a review that is still running is not called stopped when the owner of the repository is written with capitals',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'capitals',
      origin: 'https://github.com/O/Shop.git',
    })
    const url = pullRequest({
      number: 36,
      head: REVIEWED,
    })
    await link({
      titan,
      task: id,
      url,
    })
    await until({
      what: 'the branch to be recorded on the task',
      check: () => taskStateText({ task: id }).includes(`branch: o/shop ${branch}`),
    })
    await workerLine({
      titan,
      key: id,
      line: `waiting: deslop on ${url}`,
    })
    const review = {
      checkout,
      repository: 'O--Shop',
      branch,
      id: randomUUID(),
      head: REVIEWED,
      number: 36,
    }
    deslopRun({
      ...review,
      kind: 'reviewed',
    })
    await stateSays({
      task: id,
      lines: [`deslop on ${url}: running since 2099-01-01T10:00:00.000Z, step checks`],
    })
    await oneMoreLook({
      task: id,
      name: 'look-while-running',
    })
    expect(heard({ task: id })).toEqual([])

    deslopRun({
      ...review,
      kind: 'passed',
      updatedAt: '2099-01-01T10:05:00.000Z',
    })
    await hears({
      task: id,
      text: `deslop passed ${url} at aaaaaaa.`,
    })
  },
)

test(
  'a waiting worker hears that its review stopped when the process died while Othrys was down',
  async () => {
    const titan = await othrys.titan()
    const deslop = spawn(
      'sleep',
      ['600'],
    )
    onTestFinished(() => {
      deslop.kill('SIGKILL')
    })
    const task = await waitingWorker({
      titan,
      key: 'dies',
      line: 'waiting: deslop on the cart',
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
      kind: 'running',
      pid: deslop.pid,
      updatedAt: '2020-01-01T10:00:00.000Z',
    })
    await stateSays({
      task,
      lines: ['deslop on the-cart: running since 2099-01-01T10:00:00.000Z, step checks'],
    })
    expect(heard({ task })).toEqual([])

    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        const died = once(
          deslop,
          'exit',
        )
        deslop.kill('SIGKILL')
        await died
      },
    })
    await hears({
      task,
      text: 'deslop stopped on the-cart at step checks, before it was done: its process is gone.',
    })
    await oneMoreLook({
      task,
      name: 'look-after-news',
    })
    expect(heard({ task })).toHaveLength(1)
  },
)

test(
  'a waiting worker hears that its review stopped when Othrys saw the process die, whatever its line says',
  async () => {
    const titan = await othrys.titan()
    const deslop = spawn(
      'sleep',
      ['600'],
    )
    onTestFinished(() => {
      deslop.kill('SIGKILL')
    })
    const task = await waitingWorker({
      titan,
      key: 'seen-dying',
      line: 'waiting: CI on the cart',
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
      kind: 'running',
      pid: deslop.pid,
      updatedAt: '2020-01-01T10:00:00.000Z',
    })
    await stateSays({
      task,
      lines: ['deslop on the-cart: running since 2099-01-01T10:00:00.000Z, step checks'],
    })
    deslop.kill('SIGKILL')
    await hears({
      task,
      text: 'deslop stopped on the-cart at step checks, before it was done: its process is gone.',
    })
  },
)

test(
  'a worker that waits for something else hears nothing of a review that was dead before Othrys looked',
  async () => {
    const titan = await othrys.titan()
    const task = await waitingWorker({
      titan,
      key: 'held',
      line: 'waiting: held to save quota; #7 is green, review needs one more run',
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
      number: 7,
      kind: 'running',
      pid: endedProcess(),
      updatedAt: '2020-01-01T10:00:00.000Z',
    })
    await oneMoreLook({
      task,
      name: 'another-look',
    })
    expect(heard({ task })).toEqual([])
  },
)

test(
  'a worker hears of a review that ended more than a day ago only when it waits for it',
  async () => {
    const titan = await othrys.titan()
    const clock = useFakeClock({
      now: '2099-01-01T10:00:00.000Z',
      dateOnly: true,
    })
    const task = await waitingWorker({
      titan,
      key: 'long-done',
      line: 'done: the cart is ready',
    })
    const ended = ({
      name,
      updatedAt,
    }: {
      name: string
      updatedAt: string
    }) => deslopRun({
      checkout: tempCheckout({
        task,
        name,
      }),
      branch: name,
      kind: 'failed',
      updatedAt,
    })
    clock.set({ at: '2099-01-03T12:00:00.000Z' })
    ended({
      name: 'the-old',
      updatedAt: '2099-01-02T11:00:00.000Z',
    })
    await oneMoreLook({
      task,
      name: 'another-look',
    })
    expect(heard({ task })).toEqual([])

    ended({
      name: 'the-fresh',
      updatedAt: '2099-01-03T11:00:00.000Z',
    })
    await hears({
      task,
      text: 'deslop failed on the-fresh',
    })
    expect(heard({ task }).join()).not.toContain('the-old')
  },
)

test(
  'a worker hears how a review ended also when only its review file is left',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      branch,
    } = await startedTask({
      titan,
      project: 'only-review-file',
    })
    await until({
      what: 'the branch to be recorded on the task',
      check: () => taskStateText({ task: id }).includes(`branch: o/shop ${branch}`),
    })
    await workerLine({
      titan,
      key: id,
      line: 'waiting: the cart',
    })
    const { record } = deslopRun({
      checkout: join(
        process.env.TMPDIR!,
        'checkout-of-nobody',
      ),
      branch,
      kind: 'failed',
    })
    await hears({
      task: id,
      text: `deslop failed on ${branch}: tests. Read ${record}, fix it`,
    })
  },
)

const reviewsEndedInTurn = async ({
  titan,
  key,
  line,
  restart = false,
}: {
  titan: Titan
  key: string
  line: string
  restart?: boolean
}) => {
  const task = await waitingWorker({
    titan,
    key,
    line,
  })
  const { turnStartedAt } = (await titan.owner({
    args: [
      'task',
      'show',
      key,
      '--full',
    ],
  })).task

  const finish = () => {
    for (const [
      name,
      number,
      id,
    ] of [
        [
          'cart',
          7,
          '2271f68b-3ca3-4520-8eca-4db367db75f5',
        ],
        [
          'menu',
          8,
          '3271f68b-3ca3-4520-8eca-4db367db75f5',
        ],
      ] as const) {
      deslopRun({
        checkout: tempCheckout({
          task,
          name,
        }),
        branch: `the-${name}`,
        id,
        number,
        kind: 'failed',
        updatedAt: turnStartedAt,
      })
    }
  }

  if (restart) {
    await othrys.restart({
      restored: titan,
      whileStopped: finish,
    })
  } else {
    finish()
  }

  return task
}

test.each([
  {
    line: 'deslop on #7',
    restart: false,
  },
  {
    line: 'local deslop review on #7',
    restart: false,
  },
  {
    line: 'held to save quota; #7 is green, deslop needs one more run',
    restart: false,
  },
  {
    line: 'the local DESLOP review on #7',
    restart: true,
  },
  {
    line: 'review 2271f68b-3ca3-4520-8eca-4db367db75f5',
    restart: false,
  },
  {
    line: 'review 2271f68b-3ca3-4520-8eca-4db367db75f5',
    restart: true,
  },
])(
  'a worker hears once of its finished review when waiting for $line (restart: $restart), and of no other',
  async ({
    line,
    restart,
  }) => {
    const titan = await othrys.titan()
    const task = await reviewsEndedInTurn({
      titan,
      key: 'writes-late',
      line: `waiting: ${line}`,
      restart,
    })
    await hears({
      task,
      text: 'deslop failed on the-cart, step check-fix 1: tests.',
    })
    await oneMoreLook({
      task,
      name: 'another-look',
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'menu',
      }),
      branch: 'the-menu',
      id: '3271f68b-3ca3-4520-8eca-4db367db75f5',
      number: 8,
      kind: 'failed',
      updatedAt: '2099-01-01T12:00:00.000Z',
    })
    await oneMoreLook({
      task,
      name: 'after-other-review',
    })
    expect(heard({ task })).toHaveLength(1)
    expect(heard({ task }).join()).not.toContain('the-menu')
    await othrys.restart({ restored: titan })
    await oneMoreLook({
      task,
      name: 'after-told-restart',
    })
    expect(heard({ task })).toHaveLength(1)
  },
)

test.each([
  { line: 'Titan: merge #7, deslop passed' },
  { line: 'owner: approve #7, deslop passed' },
])(
  'a worker that waits for $line hears only reviews that end after its line',
  async ({ line }) => {
    const titan = await othrys.titan()
    const task = await reviewsEndedInTurn({
      titan,
      key: 'knows',
      line: `waiting: ${line}`,
    })
    await oneMoreLook({
      task,
      name: 'another-look',
    })
    expect(heard({ task })).toEqual([])
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'later',
      }),
      branch: 'later',
      kind: 'failed',
    })
    await hears({
      task,
      text: 'deslop failed on later',
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'later-pass',
      }),
      branch: 'later-pass',
      kind: 'passed',
    })
    await hears({
      task,
      text: 'deslop passed later-pass',
    })
    expect(heard({ task })).toHaveLength(2)
    await chooseForTask({
      titan,
      task,
      after: 'off',
    })
    await stateSays({
      task,
      lines: [],
    })
    expect(toldOff({ task })).toBe(0)
  },
)

test(
  'a worker that reported done hears of a later review only when it did not simply pass',
  async () => {
    const titan = await othrys.titan()
    const task = await waitingWorker({
      titan,
      key: 'reported-done',
      line: 'done: the cart is ready',
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
      kind: 'passed',
    })
    await oneMoreLook({
      task,
      name: 'another-look',
    })
    expect(heard({ task })).toEqual([])

    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'second',
      }),
      branch: 'the-second',
      kind: 'failed',
    })
    await hears({
      task,
      text: 'deslop failed on the-second',
    })
  },
)

const chooseForTask = ({
  titan,
  task,
  after,
}: {
  titan: Titan
  task: string
  after: 'on' | 'off'
}) => titan.owner({
  args: [
    'deslop',
    `--${after}`,
    '--task',
    task,
  ],
})

const briefOf = ({ task }: { task: string }) => othrys.claude.sessions
  .filter(({ env }) => env.OTHRYS_TASK === task)
  .flatMap(({ received }) => received)
  .join('\n')

test(
  'switched off for the project or the Titan, reviews are silent and new workers are told not to run deslop, unless the task itself is on',
  async () => {
    const titan = await othrys.titan()
    const {
      id,
      project,
      checkout,
      branch,
    } = await startedTask({
      titan,
      project: 'quiet',
    })
    writeFileSync(
      join(
        project,
        'deslop.config.json',
      ),
      '{}',
    )
    deslopRun({
      checkout,
      branch,
      kind: 'passed',
      head: REVIEWED,
    })
    const line = `deslop on ${branch}: passed at aaaaaaa`
    await stateSays({
      task: id,
      lines: [line],
    })

    editSettings({
      change: ({ document }) => {
        document.projects.quiet!.deslop = false
      },
    })
    await stateSays({
      task: id,
      lines: [],
    })
    const url = pullRequest({
      number: 61,
      head: NEWER,
    })
    await link({
      titan,
      task: id,
      url,
    })
    const merged = await titan.owner({
      args: [
        'task',
        'merge',
        id,
        '--url',
        url,
      ],
    })
    expect(JSON.stringify(merged.notices ?? [])).not.toContain('deslop')

    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Another change',
        '--project',
        'quiet',
      ],
    })
    await until({
      what: 'the new worker to be told not to run deslop',
      check: () => briefOf({ task: card.id }).includes('deslop is switched off for this task. Do not run it'),
    })
    expect(briefOf({ task: card.id })).not.toContain('Start it with --detach')

    await chooseForTask({
      titan,
      task: id,
      after: 'on',
    })
    await stateSays({
      task: id,
      lines: [line],
    })
    await chooseForTask({
      titan,
      task: id,
      after: 'off',
    })
    editSettings({
      change: ({ document }) => {
        delete document.projects.quiet!.deslop
      },
    })
    await stateSays({
      task: id,
      lines: [],
    })
  },
)

const toldOff = ({ task }: { task: string }) => briefOf({ task })
  .split('deslop is switched off for this task. Go on without its review.').length - 1

test.each([
  { line: 'local deslop on the cart' },
  { line: 'review 2271f68b-3ca3-4520-8eca-4db367db75f5' },
])(
  'a Titan switched off tells a worker waiting for $line once to go on',
  async ({ line }) => {
    const titan = await othrys.titan()
    const task = await waitingWorker({
      titan,
      key: 'let-go',
      line: `waiting: ${line}`,
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
      id: '2271f68b-3ca3-4520-8eca-4db367db75f5',
      kind: 'running',
    })
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.deslop = false
      },
    })
    await until({
      what: 'the waiting worker to be told that deslop is off',
      check: () => toldOff({ task }) > 0,
    })
    deslopRun({
      checkout: tempCheckout({
        task,
        name: 'cart',
      }),
      branch: 'the-cart',
      kind: 'failed',
    })
    const other = await othrys.titan()
    const loud = await waitingWorker({
      titan: other,
      key: 'still-on',
      line: 'waiting: the cart',
    })
    deslopRun({
      checkout: tempCheckout({
        task: loud,
        name: 'cart',
      }),
      branch: 'the-cart',
      kind: 'failed',
    })
    await hears({
      task: loud,
      text: 'deslop failed on the-cart',
    })
    expect(heard({ task })).toEqual([])
    expect(toldOff({ task })).toBe(1)
    const unrelated = await waitingWorker({
      titan,
      key: 'unrelated-id',
      line: 'waiting: task 2271f68b-3ca3-4520-8eca-4db367db75f5',
    })
    await chooseForTask({
      titan,
      task: unrelated,
      after: 'on',
    })
    await oneMoreLook({
      task: unrelated,
      name: 'unrelated-look',
    })
    await chooseForTask({
      titan,
      task: unrelated,
      after: 'off',
    })
    await stateSays({
      task: unrelated,
      lines: [],
    })
    expect(toldOff({ task: unrelated })).toBe(0)

    await othrys.restart({ restored: titan })
    const keepsItOn = await waitingWorker({
      titan,
      key: 'keeps-it-on',
      line: 'waiting: the cart',
    })
    await chooseForTask({
      titan,
      task: keepsItOn,
      after: 'on',
    })
    deslopRun({
      checkout: tempCheckout({
        task: keepsItOn,
        name: 'cart',
      }),
      branch: 'the-cart',
      kind: 'failed',
    })
    await hears({
      task: keepsItOn,
      text: 'deslop failed on the-cart',
    })
    expect(toldOff({ task })).toBe(1)
  },
)

test(
  'only a worker of a project that uses deslop is told to run it, without a watcher of its own',
  async () => {
    const titan = await othrys.titan()
    const without = await startedTask({
      titan,
      project: 'plain',
    })
    expect(briefOf({ task: without.id })).toContain('<othrys-worker')
    expect(briefOf({ task: without.id })).not.toContain('deslop')

    writeFileSync(
      join(
        without.project,
        'deslop.config.json',
      ),
      '{}',
    )
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Add the checkout',
        '--project',
        'plain',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        card.id,
      ],
    })
    await until({
      what: 'the second worker to be told about deslop',
      check: () => briefOf({ task: card.id }).includes('Othrys wakes you when it passes, asks something, fails or stops'),
    })
  },
)

test(
  'the server goes on with other work while it reads the reviews of a task',
  async () => {
    const task = `task-${randomUUID()}`
    const { id: run } = deslopRun({
      checkout: join(
        tempFolderPath({ task }),
        'checkout',
      ),
      branch: 'read-beside-other-work',
      kind: 'passed',
    })
    const card = { id: task } as Card
    const reader = createReviewReader()
    await taskReviews({
      card,
      reader,
    })
    let otherWorkRan = false
    setImmediate(() => {
      otherWorkRan = true
    })

    const reviews = await taskReviews({
      card,
      reader,
    })

    expect(reviews.map(review => review.run)).toEqual([run])
    expect(otherWorkRan).toBe(true)
  },
)
