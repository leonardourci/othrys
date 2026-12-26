// Runs for: apps/server/changelog, apps/server/upgrade, apps/web/src/changelog
// Holds: the startup's comparison with the build the home last started, the For agents message it posts once in each Titan's chat, inline or as a pointer, and `othrys changelog` over the build's own changelog with `--since`, `--agents` and `--last-upgrade`.
import type { ChangelogItem, ChangelogRelease } from '#changelog/notes.ts'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeAll, expect, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { removeScratch } from '../setup/scratch.ts'

const SECTIONS = [
  'New',
  'Improved',
  'Fixed',
  'Upgrade notes',
  'For agents',
  'Internal',
]
const TELL = 'If a running worker needs one of these for what it is doing now, tell it that one. Otherwise don\'t message it.'

let othrys: Othrys
let build: string
let pr = 0

const item = ({
  text,
  section = 'For agents',
  date = '2026-12-20',
  release,
}: {
  text: string
  section?: string
  date?: string
  release?: string
}): ChangelogItem => {
  pr += 1

  return {
    key: `${date}-${String(pr).padStart(
      8,
      '0',
    )}`,
    date,
    pr,
    section,
    fold: section === 'For agents',
    text,
    release,
  }
}

const install = ({
  label,
  items,
  releases = [],
}: {
  label: string
  items: ChangelogItem[]
  releases?: ChangelogRelease[]
}) => {
  writeFileSync(
    join(
      build,
      'version.json',
    ),
    JSON.stringify({ label }),
  )
  writeFileSync(
    join(
      build,
      'changelog.json',
    ),
    JSON.stringify({
      items: items.toReversed(),
      releases,
      sections: SECTIONS,
    }),
  )
}

const upgrade = async ({
  from,
  to,
  items,
}: {
  from: string
  to: string
  items: ChangelogItem[]
}) => {
  install({
    label: from,
    items: [],
  })
  await othrys.restart()
  install({
    label: to,
    items,
  })
  await othrys.restart()
}

const upgradeMessages = async ({ titanId }: { titanId: string }): Promise<string[]> => {
  const titan = await othrys.titan({
    id: titanId,
    create: false,
  })
  const { messages } = await titan.owner({
    args: [
      'titan',
      'messages',
    ],
  })
  const listed: { text: string }[] = Array.isArray(messages) ? messages : []

  return listed.map(message => message.text).filter(text => text.startsWith('Othrys was upgraded'))
}

const changelog = async ({ args }: { args: string[] }) => {
  const titan = await othrys.titan({
    id: 'default',
    create: false,
  })

  return (await titan.owner({
    args: [
      'changelog',
      ...args,
    ],
  })).changes
}

beforeAll(async () => {
  build = mkdtempSync(join(
    tmpdir(),
    'othrys-build-',
  ))
  install({
    label: 'v0.5.0',
    items: [item({ text: 'Workers read their brief before anything else.' })],
  })
  othrys = await startOthrys({ build })
})

test(
  'the first start with a changelog saves its changes and tells agents nothing',
  async () => {
    const before = await upgradeMessages({ titanId: 'default' })
    rmSync(
      join(
        othrysHome(),
        'changelog-last-start.json',
      ),
      { force: true },
    )
    install({
      label: 'v0.5.0',
      items: [item({ text: 'Workers read their brief before anything else.' })],
    })
    await othrys.restart()
    expect(await upgradeMessages({ titanId: 'default' })).toEqual(before)
    expect(await changelog({
      args: [
        '--agents',
        '--last-upgrade',
      ],
    })).toBe('none')
  },
)

test(
  'an upgrade lists its few short For agents changes once in every Titan\'s chat',
  async () => {
    const other = await othrys.titan()
    const before = await upgradeMessages({ titanId: 'default' })
    const workers = item({ text: 'Update or restart running workers: their instructions changed.' })
    const cost = item({ text: '`task show` now prints the cost.' })
    await upgrade({
      from: 'v0.5.0',
      to: 'canary-2026-12-22-0030',
      items: [
        item({
          text: '**Faster boards.** Opening a board is quicker.',
          section: 'New',
        }),
        workers,
        cost,
      ],
    })
    const text = [
      'Othrys was upgraded from 0.5.0 to 22 December 2026. What agents need to know:',
      `- ${cost.text}`,
      `- ${workers.text}`,
      TELL,
    ].join('\n')

    expect((await upgradeMessages({ titanId: 'default' })).slice(before.length)).toEqual([text])
    await until({
      what: 'the upgrade message in the other Titan\'s chat',
      check: async () => (await upgradeMessages({ titanId: other.id })).includes(text),
    })
    expect(Object.values(await changelog({
      args: [
        '--agents',
        '--last-upgrade',
      ],
    }))).toEqual([
      {
        'For agents': [
          cost.text,
          workers.text,
        ],
      },
    ])

    await othrys.restart()

    expect((await upgradeMessages({ titanId: 'default' })).slice(before.length)).toEqual([text])
    expect(Object.values(await changelog({ args: ['--last-upgrade'] }))).toEqual([
      {
        'New': ['**Faster boards.** Opening a board is quicker.'],
        'For agents': [
          cost.text,
          workers.text,
        ],
      },
    ])
  },
)

test(
  'more than five For agents changes, or a long one, point agents to the changelog command instead',
  async () => {
    const before = await upgradeMessages({ titanId: 'default' })
    await upgrade({
      from: 'canary-2026-12-22-1200',
      to: 'v0.6.0',
      items: Array.from(
        { length: 6 },
        (
          _,
          index,
        ) => item({ text: `Change ${index + 1} for agents.` }),
      ),
    })
    await upgrade({
      from: 'v0.6.0-canary.3',
      to: 'v0.6.1',
      items: [item({ text: `A long change for agents. ${'It explains a lot. '.repeat(20)}` })],
    })

    expect((await upgradeMessages({ titanId: 'default' })).slice(before.length)).toEqual([
      'Othrys was upgraded from 22 December 2026 to 0.6.0. 6 changes for agents came with it; read them with `othrys changelog --agents --last-upgrade`.\nIf a running worker needs one of them for what it is doing now, tell it that one. Otherwise don\'t message it.',
      'Othrys was upgraded from the previous build to 0.6.1. A change for agents came with it; read it with `othrys changelog --agents --last-upgrade`.\nIf a running worker needs it for what it is doing now, tell it. Otherwise don\'t message it.',
    ])
  },
)

test(
  'an upgrade without For agents changes tells agents nothing but still counts as the last upgrade',
  async () => {
    const before = await upgradeMessages({ titanId: 'default' })
    const fixed = item({
      text: 'The board scrolls again.',
      section: 'Fixed',
    })
    await upgrade({
      from: 'v0.6.1',
      to: 'v0.6.2',
      items: [fixed],
    })

    expect((await upgradeMessages({ titanId: 'default' })).slice(before.length)).toEqual([])
    expect(Object.values(await changelog({ args: ['--last-upgrade'] }))).toEqual([{ Fixed: [fixed.text] }])
    expect(await changelog({
      args: [
        '--agents',
        '--last-upgrade',
      ],
    })).toBe('none')
  },
)

test(
  'an upgrade message a Titan has not posted yet still reaches it after a later upgrade, and its changes stay in --last-upgrade',
  async () => {
    const earlierChange = item({ text: 'Workers read the board first.' })
    install({
      label: 'v0.7.0',
      items: [earlierChange],
    })
    await othrys.restart()
    const late = await othrys.titan()
    const lastStartFile = join(
      othrysHome(),
      'changelog-last-start.json',
    )
    const earlier = 'Othrys was upgraded from 0.6.2 to 0.7.0. A change for agents came with it; read it with `othrys changelog --agents --last-upgrade`.'
    writeFileSync(
      lastStartFile,
      JSON.stringify({
        ...JSON.parse(readFileSync(
          lastStartFile,
          'utf8',
        )),
        lastUpgrade: { items: [earlierChange.key] },
        notices: [
          {
            id: 'upgrade-notes:2026-12-21T00:00:00.000Z',
            text: earlier,
            titans: [late.id],
          },
        ],
      }),
    )
    const added = item({ text: 'Workers say when they wait.' })
    install({
      label: 'v0.7.1',
      items: [
        earlierChange,
        added,
      ],
    })
    await othrys.restart()

    await until({
      what: 'both upgrade messages in the late Titan\'s chat',
      check: async () => {
        const messages = await upgradeMessages({ titanId: late.id })

        return messages.length === 2 && messages[0] === earlier && messages[1]!.includes(added.text)
      },
    })
    expect(Object.values(await changelog({
      args: [
        '--agents',
        '--last-upgrade',
      ],
    }))).toEqual([
      {
        'For agents': [
          added.text,
          earlierChange.text,
        ],
      },
    ])
  },
)

test(
  'a changelog-last-start.json Othrys cannot read does not stop it from starting',
  async () => {
    const lastStartFile = join(
      othrysHome(),
      'changelog-last-start.json',
    )
    const shown = item({ text: 'Othrys starts even when its saved changes cannot be read.' })
    rmSync(
      lastStartFile,
      { force: true },
    )
    mkdirSync(lastStartFile)

    try {
      install({
        label: 'v0.8.0',
        items: [shown],
      })
      await othrys.restart()
      expect(Object.values(await changelog({ args: ['--agents'] }))).toEqual([{ 'For agents': [shown.text] }])
    } finally {
      removeScratch({ path: lastStartFile })
    }
  },
)

test(
  'othrys changelog lists this build\'s changes newest first by release or day, and --since keeps those after a release',
  async () => {
    const older = item({
      text: '**Older.** It came first.',
      section: 'New',
      date: '2026-11-01',
      release: '0.4.0',
    })
    const released = item({
      text: '**Faster boards.** Opening a board is quicker.',
      section: 'New',
      date: '2026-12-01',
      release: '0.5.0',
    })
    const releasedNote = item({
      text: 'Workers read their brief first.',
      date: '2026-12-01',
      release: '0.5.0',
    })
    const unreleased = item({
      text: 'Workers report their cost.',
      date: '2026-12-21',
    })
    install({
      label: 'canary-2026-12-21-0900',
      items: [
        older,
        released,
        releasedNote,
        unreleased,
      ],
      releases: [
        {
          version: '0.5.0',
          title: 'faster boards',
          intro: '',
        },
        {
          version: '0.4.0',
          title: 'older',
          intro: '',
        },
      ],
    })
    await othrys.restart()

    const all = await changelog({ args: [] })
    expect(Object.keys(all)).toEqual([
      expect.stringContaining('2026'),
      'Othrys 0.5.0: faster boards',
      'Othrys 0.4.0: older',
    ])
    expect(Object.values(all)).toEqual([
      { 'For agents': [unreleased.text] },
      {
        'New': [released.text],
        'For agents': [releasedNote.text],
      },
      { New: [older.text] },
    ])
    expect(Object.values(await changelog({
      args: [
        '--since',
        '0.4.0',
        '--agents',
      ],
    }))).toEqual([
      { 'For agents': [unreleased.text] },
      { 'For agents': [releasedNote.text] },
    ])
    expect(Object.values(await changelog({
      args: [
        '--since',
        'v0.5.0',
      ],
    }))).toEqual([{ 'For agents': [unreleased.text] }])

    const titan = await othrys.titan({
      id: 'default',
      create: false,
    })
    expect((await titan.ownerRefused({
      args: [
        'changelog',
        '--since',
        'soon',
      ],
    })).code).toBe('VALIDATION_ERROR')
  },
)
