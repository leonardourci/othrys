import { fakeGithubTools } from './setup/github.ts'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { writeRecord } from './setup/fixtures/write-record.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { createProject } from './setup/projects.ts'
import { useFakeClock } from './setup/clock.ts'
import { columnOf, editSettings, savedSettings } from './setup/settings-file.ts'

let othrys: Othrys
const github = join(
  process.env.TMPDIR!,
  'github',
)

beforeAll(async () => {
  for (const repository of [
    'shop',
    'other',
  ]) {
    mkdirSync(
      join(
        github,
        'o',
        repository,
      ),
      { recursive: true },
    )
  }

  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys({ queueDelay: 100 })
})

const pullRequestFile = ({
  repository,
  number,
}: {
  repository: string
  number: number
}) => join(
  github,
  'o',
  repository,
  `${number}.json`,
)

const publish = ({
  repository = 'shop',
  number,
  state = 'open',
  checks = '1 passed, 0 failed, 1 total',
  ...answers
}: {
  repository?: string
  number: number
  state?: 'open' | 'merged'
  checks?: string
  mergeBehavior?: 'queued'
  head?: string
  branch?: string
  notes?: string[]
  checksAfterPush?: readonly never[]
  statusesAfterPush?: readonly {
    context: string
    state: string
  }[]
  draft?: boolean
  timingChecks?: readonly object[]
  cancelled?: readonly object[]
  lostAnswer?: {
    error: string
    merged?: boolean
    held?: boolean
  }
}) => writeRecord({
  file: pullRequestFile({
    repository,
    number,
  }),
  content: JSON.stringify({
    state,
    title: 'Ship the cart',
    head: 'e'.repeat(40),
    checks,
    ...answers,
  }),
})

const url = ({
  repository = 'shop',
  number,
}: {
  repository?: string
  number: number
}) => `https://github.com/o/${repository}/pull/${number}`

const task = async ({
  titan,
  key,
  args = [],
}: {
  titan: Titan
  key: string
  args?: string[]
}) => titan.owner({
  args: [
    'task',
    'create',
    '--no-start',
    '--title',
    `Task ${key}`,
    '--key',
    key,
    ...args,
  ],
})

const reasons = ({ receipt }: { receipt: { notices?: { reason: string }[] } }) =>
  (receipt.notices ?? []).map(notice => notice.reason).join('\n')

test(
  'a column without a repository tracks its tasks by name, and only a column with one takes landing and merge rules',
  async () => {
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.projects.notes = { titans: [titan.id] }
      },
    })
    await task({
      titan,
      key: 'note',
      args: [
        '--project',
        'notes',
      ],
    })
    expect((await titan.task({ key: 'note' })).project).toBe('notes')
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toContainEqual(expect.objectContaining({ name: 'notes' }))
    expect((await titan.ownerRefused({
      args: [
        'project',
        'set',
        'notes',
        '--landing',
        'branch',
      ],
    })).error).toContain('needs repo')
  },
)

test(
  'a pull request link moves a task without a column into the one whose GitHub link names its repository, and none or two claiming it leave it in Ideas with a notice',
  async () => {
    const titan = await othrys.titan()
    const path = await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    const column = columnOf({ path })!
    expect(savedSettings().projects[column].github).toEqual(['o/shop'])

    publish({ number: 61 })
    await task({
      titan,
      key: 'linked',
    })
    await titan.owner({
      args: [
        'link',
        'linked',
        '--url',
        url({ number: 61 }),
      ],
    })
    expect((await titan.task({ key: 'linked' })).project).toBe(column)

    editSettings({
      change: ({ document }) => {
        document.projects.notes = { titans: [titan.id] }
      },
    })
    publish({ number: 63 })
    await task({
      titan,
      key: 'already-assigned',
      args: [
        '--project',
        'notes',
      ],
    })
    expect(reasons({
      receipt: await titan.owner({
        args: [
          'link',
          'already-assigned',
          '--url',
          url({ number: 63 }),
        ],
      }),
    })).toContain('the task stays in notes')
    expect((await titan.task({ key: 'already-assigned' })).project).toBe('notes')

    publish({
      repository: 'other',
      number: 7,
    })
    await task({
      titan,
      key: 'unclaimed',
    })
    expect(reasons({
      receipt: await titan.owner({
        args: [
          'link',
          'unclaimed',
          '--url',
          url({
            repository: 'other',
            number: 7,
          }),
        ],
      }),
    })).toContain('No column links o/other')
    expect((await titan.task({ key: 'unclaimed' })).project).toBe('none')

    editSettings({
      change: ({ document }) => {
        document.projects[column].github = [
          'o/shop',
          'O/Shop',
        ]
      },
    })
    const invalidLinks = await titan.owner({
      args: [
        'settings',
        'show',
      ],
    })
    expect(invalidLinks.issue).toContain(`projects.${column}.github`)

    editSettings({
      change: ({ document }) => {
        document.projects[column].github = ['o/shop']
        document.projects.mirror = {
          titans: [titan.id],
          github: ['o/shop'],
        }
      },
    })
    publish({ number: 62 })
    await task({
      titan,
      key: 'contested',
    })
    expect(reasons({
      receipt: await titan.owner({
        args: [
          'link',
          'contested',
          '--url',
          url({ number: 62 }),
        ],
      }),
    })).toContain(`o/shop is linked by columns ${column}, mirror`)
    expect((await titan.task({ key: 'contested' })).project).toBe('none')
  },
)

test(
  'a task created in a folder inside a repository joins that column, and a folder no column holds leaves it in Ideas with a notice',
  async () => {
    const titan = await othrys.titan()
    const path = await createProject({
      titan,
      landing: 'pr',
      name: 'garden',
    })
    const inside = join(
      path,
      'docs',
    )
    mkdirSync(inside)
    await task({
      titan,
      key: 'inside',
      args: [
        '--folder',
        inside,
      ],
    })
    expect((await titan.task({ key: 'inside' })).project).toBe(columnOf({ path }))

    const outside = titan.folder({ name: 'loose' })
    expect(reasons({
      receipt: await task({
        titan,
        key: 'outside',
        args: [
          '--folder',
          outside,
        ],
      }),
    })).toContain('No column has')
    expect((await titan.task({ key: 'outside' })).project).toBe('none')

    editSettings({
      change: ({ document }) => {
        document.projects.docs = {
          repo: inside,
          titans: [titan.id],
        }
      },
    })
    const contested = await task({
      titan,
      key: 'nested',
      args: [
        '--folder',
        inside,
      ],
    })
    expect(reasons({ receipt: contested })).toContain('so the task stays in Ideas')
    expect((await titan.task({ key: 'nested' })).project).toBe('none')
  },
)

const watch = async ({
  titan,
  key,
  link,
}: {
  titan: Titan
  key: string
  link: string
}) => {
  await titan.owner({
    args: [
      'link',
      key,
      '--url',
      link,
    ],
  })
  await titan.owner({
    args: [
      'task',
      'refresh-links',
      key,
    ],
  })
}

const automaticTask = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const path = await createProject({
    titan,
    landing: 'pr',
    remote: 'https://github.com/o/shop.git',
  })
  await titan.owner({
    args: [
      'project',
      'set',
      path,
      '--merge',
      'auto',
    ],
  })
  await task({
    titan,
    key,
    args: [
      '--project',
      columnOf({ path })!,
    ],
  })
}

test(
  'under the automatic rule Othrys merges a green pull request by itself without waking Titan and leaves one routine line in its chat',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the cart.' })
    await until({
      what: 'the first turn to finish',
      check: () => session.answered === 1,
    })
    await automaticTask({
      titan,
      key: 'auto',
    })
    publish({ number: 71 })
    await watch({
      titan,
      key: 'auto',
      link: url({ number: 71 }),
    })
    await until({
      what: 'Othrys to merge the green pull request',
      check: () => (JSON.parse(readFileSync(
        pullRequestFile({
          repository: 'shop',
          number: 71,
        }),
        'utf8',
      )) as { merges?: number }).merges === 1,
    })
    await until({
      what: 'the routine line in Titan’s chat',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages?.some(message => message.kind === 'routine'
        && message.text.includes(url({ number: 71 }))),
    })
    expect(session.received.some(text => text.includes(url({ number: 71 })))).toBe(false)
  },
)

const submissions = ({ number }: { number: number }) => {
  const calls = join(
    github,
    'calls.jsonl',
  )

  return existsSync(calls) ? readFileSync(
    calls,
    'utf8',
  ).split('\n')
    .filter(line => line.includes('PUT') && line.includes(`/pulls/${number}/merge`)).length : 0
}

const mergedLines = ({
  titan,
  number,
}: {
  titan: Titan
  number: number
}) => (loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
  .filter(message => message.kind === 'routine' && message.text.includes(url({ number })))

const automaticMerge = async ({ number }: { number: number }) => {
  const titan = await othrys.titan()
  await automaticTask({
    titan,
    key: 'lost',
  })
  await watch({
    titan,
    key: 'lost',
    link: url({ number }),
  })

  return titan
}

test(
  'the automatic rule leaves a draft alone, and a pull request whose checks failed, were cancelled, still run, have not run or miss a required one',
  async () => {
    const titan = await othrys.titan()
    await automaticTask({
      titan,
      key: 'held',
    })
    const rules = join(
      github,
      'o',
      'shop',
      'evidence.json',
    )
    writeRecord({
      file: rules,
      content: JSON.stringify({
        rules: [
          {
            type: 'required_status_checks',
            parameters: { required_status_checks: [{ context: 'Build' }] },
          },
        ],
      }),
    })
    onTestFinished(() => rmSync(rules))

    const checked = ({
      number,
      name = 'Build',
      status = 'completed',
      conclusion = 'success',
      ...answers
    }: {
      number: number
      name?: string
      status?: string
      conclusion?: string
      checks?: string
      draft?: boolean
      cancelled?: readonly object[]
    }) => {
      const head = String(number).repeat(20)
      publish({
        number,
        head,
        timingChecks: [
          {
            name,
            status,
            conclusion: status === 'completed' ? conclusion : null,
            app: { id: 1 },
            head_sha: head,
          },
        ],
        ...answers,
      })

      return url({ number })
    }

    const noChecks = {
      repository: 'other',
      number: 80,
    }
    publish({
      ...noChecks,
      checks: '0 passed, 0 failed, 0 total',
    })
    const held = [
      url(noChecks),
      checked({
        number: 81,
        checks: '0 passed, 1 failed, 1 total',
        conclusion: 'failure',
      }),
      checked({
        number: 79,
        checks: '1 passed, 0 failed, 1 cancelled, 2 total',
        cancelled: [
          {
            check: 1,
            run: 1,
            note: 'The run was canceled by @someone.',
          },
        ],
      }),
      checked({
        number: 82,
        checks: '0 passed, 0 failed, 1 total',
        status: 'in_progress',
      }),
      checked({
        number: 83,
        draft: true,
      }),
      checked({
        number: 84,
        name: 'Lint',
      }),
    ]

    for (const link of held) {
      await watch({
        titan,
        key: 'held',
        link,
      })
    }

    const links = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'held',
        '--full',
      ],
    })).task.links as {
      url: string
      state?: string
      checkedAt?: string
    }[]
    await until({
      what: 'Othrys to read every held pull request',
      check: async () => (await links()).every(link => link.checkedAt),
    })

    const green = checked({ number: 85 })
    await watch({
      titan,
      key: 'held',
      link: green,
    })
    await until({
      what: 'Othrys to merge the green pull request after passing the held ones',
      check: async () => (await links()).some(link => link.url === green && link.state === 'merged'),
    })
    expect((await links()).filter(link => link.state === 'open').map(link => link.url)).toEqual(held)
  },
)

test(
  'two merges of one pull request asked at the same moment submit it once',
  async () => {
    const titan = await othrys.titan()
    await task({
      titan,
      key: 'twice',
    })
    publish({ number: 86 })
    await titan.owner({
      args: [
        'link',
        'twice',
        '--url',
        url({ number: 86 }),
      ],
    })
    const merge = () => titan.owner({
      args: [
        'task',
        'merge',
        'twice',
        '--url',
        url({ number: 86 }),
      ],
    })
    const answers = await Promise.all([
      merge(),
      merge(),
    ])

    expect(answers.map(answer => answer.merge)).toContain('merged')
    expect(submissions({ number: 86 })).toBe(1)
  },
)

test(
  'an automatic merge whose answer was lost is submitted again by itself, and says it merged only once GitHub did',
  async () => {
    publish({
      number: 72,
      lostAnswer: { error: 'error: HTTP 502: Bad Gateway' },
    })
    const titan = await automaticMerge({ number: 72 })
    const attempt = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'lost',
        '--full',
      ],
    })).task.links
      .find((link: { url: string }) => link.url === url({ number: 72 }))?.mergeAttempt
    const lost = await until({
      what: 'Othrys to read the pull request again after the lost answer',
      check: async () => {
        const saved = await attempt()

        return submissions({ number: 72 }) === 1 && saved?.detail?.includes('has not confirmed') && saved
      },
    })
    const secondsAfterLost = ({ seconds }: { seconds: number }) =>
      new Date(Date.parse(lost.requestedAt) + seconds * 1000).toISOString()

    publish({
      number: 72,
      mergeBehavior: 'queued',
    })
    const clock = useFakeClock({
      now: secondsAfterLost({ seconds: 60 }),
      dateOnly: true,
    })
    await until({
      what: 'Othrys to submit the merge again',
      check: () => submissions({ number: 72 }) === 2,
    })
    clock.set({ at: secondsAfterLost({ seconds: 70 }) })
    await until({
      what: 'the merge to wait in the queue',
      check: async () => (await attempt())?.outcome === 'queued',
    })
    expect(mergedLines({
      titan,
      number: 72,
    })).toHaveLength(0)

    publish({ number: 72 })
    clock.set({ at: secondsAfterLost({ seconds: 130 }) })
    await until({
      what: 'the pull request to leave the queue and look unmerged for a moment',
      check: async () => (await attempt())?.outcome === 'unknown',
    })

    publish({
      number: 72,
      state: 'merged',
    })
    clock.set({ at: secondsAfterLost({ seconds: 140 }) })
    await until({
      what: 'the routine line once GitHub merged',
      check: () => mergedLines({
        titan,
        number: 72,
      }).length === 1,
    })
    expect(submissions({ number: 72 })).toBe(2)
  },
)

test(
  'an automatic merge a manual one confirms first still leaves its one routine line',
  async () => {
    publish({
      number: 73,
      lostAnswer: {
        error: 'error: HTTP 502: Bad Gateway',
        merged: true,
        held: true,
      },
    })
    const titan = await automaticMerge({ number: 73 })
    const gate = join(
      github,
      'merge-gate.json',
    )
    await until({
      what: 'GitHub to hold its answer after merging',
      check: () => existsSync(`${gate}.ready`),
    })

    const confirmed = await titan.owner({
      args: [
        'task',
        'merge',
        'lost',
        '--url',
        url({ number: 73 }),
      ],
    })
    const lines = mergedLines({
      titan,
      number: 73,
    })
    rmSync(gate)

    expect(confirmed.merge).toBe('merged')
    expect(lines).toHaveLength(1)
    expect(submissions({ number: 73 })).toBe(1)
  },
)

test(
  'a merge that dates the note waits for the new commit\'s checks: none registered yet and a pending status both count as running',
  async () => {
    useFakeClock({
      now: '2026-12-23T10:00:00Z',
      dateOnly: true,
    })
    const titan = await othrys.titan()
    await task({
      titan,
      key: 'dated',
    })
    const fake = ({ number }: { number: number }) => pullRequestFile({
      repository: 'shop',
      number,
    })
    const merge = ({ number }: { number: number }) => [
      'task',
      'merge',
      'dated',
      '--url',
      url({ number }),
    ]

    for (const [
      number,
      afterPush,
    ] of [
        [
          75,
          { checksAfterPush: [] },
        ],
        [
          76,
          {
            statusesAfterPush: [
              {
                context: 'preview',
                state: 'pending',
              },
            ],
          },
        ],
      ] as const) {
      publish({
        number,
        head: String(number).repeat(20),
        branch: `pr-${number}`,
        notes: [`2026-12-21-${number}-cart.md`],
        checksAfterPush: [],
        ...afterPush,
      })
      await titan.owner({
        args: [
          'link',
          'dated',
          '--url',
          url({ number }),
        ],
      })
      expect(await titan.ownerRefused({ args: merge({ number }) })).toMatchObject({
        code: 'MERGE_FAILED',
        error: expect.stringContaining('still running'),
      })
      const dated = JSON.parse(readFileSync(
        fake({ number }),
        'utf8',
      ))
      expect(dated).toMatchObject({
        state: 'open',
        notes: [`2026-12-23-${number}-cart.md`],
      })
      expect(submissions({ number })).toBe(0)

      writeRecord({
        file: fake({ number }),
        content: JSON.stringify({
          ...dated,
          statuses: [],
          timingChecks: [
            {
              name: 'Lint',
              status: 'completed',
              conclusion: 'success',
              app: { id: 1 },
              head_sha: dated.head,
            },
          ],
        }),
      })
      expect(await titan.owner({ args: merge({ number }) })).toMatchObject({
        merge: 'merged',
        head: dated.head,
      })
      expect(submissions({ number })).toBe(1)
    }
  },
)
