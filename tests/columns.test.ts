import { writeRecord } from './setup/fixtures/write-record.ts'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { createProject } from './setup/projects.ts'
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
  process.env.OTHRYS_GH_AXI = join(
    import.meta.dirname,
    'setup',
    'fixtures',
    'gh-axi.mjs',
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
}: {
  repository?: string
  number: number
  state?: 'open' | 'merged'
  checks?: string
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

test(
  'under the automatic rule Othrys merges a green pull request by itself without waking Titan and leaves one routine line in its chat',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the cart.' })
    await until({
      what: 'the first turn to finish',
      check: () => session.answered === 1,
    })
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
      key: 'auto',
      args: [
        '--project',
        columnOf({ path })!,
      ],
    })
    publish({ number: 71 })
    await titan.owner({
      args: [
        'link',
        'auto',
        '--url',
        url({ number: 71 }),
      ],
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        'auto',
      ],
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

test(
  'a Titan merge raises the owner-default notice only under the owner rule',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Merge when green.' })
    await until({
      what: 'the first turn to finish',
      check: () => session.answered === 1,
    })
    const path = await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    const column = columnOf({ path })!

    for (const [
      index,
      merge,
    ] of [
        'owner',
        'titan',
        'auto',
      ].entries()) {
      const number = 81 + index
      await titan.owner({
        args: [
          'project',
          'set',
          path,
          '--merge',
          merge,
        ],
      })
      await task({
        titan,
        key: merge,
        args: [
          '--project',
          column,
        ],
      })
      publish({
        number,
        checks: '0 passed, 0 failed, 1 total',
      })
      await titan.owner({
        args: [
          'link',
          merge,
          '--url',
          url({ number }),
        ],
      })
      const notices = reasons({
        receipt: await titan.as({ session }).run({
          args: [
            'task',
            'merge',
            merge,
            '--url',
            url({ number }),
          ],
        }),
      })

      expect(notices.includes('defaults to the owner')).toBe(merge === 'owner')
    }
  },
)
