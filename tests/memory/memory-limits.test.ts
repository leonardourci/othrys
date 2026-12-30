// Runs for: apps/server/memory, apps/server/titan, skills
// Holds: what finishing an inscribe pass does to the memory files: dated notes that leave by days or by passes, the oldest ones that leave over a limit, and the question to the owner a pass needs to finish over one.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { useFakeClock } from '../setup/clock.ts'
import { memoryFilePath } from '../setup/memory-path.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

const TODAY = '2026-12-10'
let othrys: Othrys
let clock: ReturnType<typeof useFakeClock>

beforeAll(async () => {
  othrys = await startOthrys()
})

const read = ({ file }: { file: string }) => {
  const path = memoryFilePath({ file })

  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ) : ''
}

const write = ({
  file,
  lines,
}: {
  file: string
  lines: string[]
}) => {
  const path = memoryFilePath({ file })
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    `${lines.join('\n')}\n`,
  )
}

beforeEach(() => {
  clock = useFakeClock({
    now: `${TODAY}T12:00:00.000Z`,
    dateOnly: true,
  })

  for (const file of [
    'owner.md',
    'workers.md',
    'archive.md',
  ]) {
    rmSync(
      memoryFilePath({ file }),
      { force: true },
    )
  }
})

const addProject = async ({
  titan,
  name,
  card,
}: {
  titan: Titan
  name: string
  card?: string
}) => {
  const path = titan.folder({ name })
  await titan.owner({
    args: [
      'project',
      'add',
      path,
    ],
  })

  if (card) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        card,
        '--title',
        `Work on ${name}`,
        '--project',
        path,
      ],
    })
  }

  return `projects/${name}.md`
}

const start = async ({ titan }: { titan: Titan }) => await titan.owner({
  args: [
    'titan',
    'inscribe',
    'start',
  ],
})

const finishArgs = ({ pass }: { pass: Awaited<ReturnType<typeof start>> }) => [
  'titan',
  'inscribe',
  'finish',
  '--key',
  String(pass.milestone),
  '--through',
  String(pass.through),
]

const askOwner = ({
  titan,
  task,
  text,
}: {
  titan: Titan
  task: string
  text: string
}) => titan.owner({
  args: [
    'send',
    '--task',
    task,
    '--to-owner',
    '--text',
    text,
  ],
})

test(
  'a finished pass counts once on the dated notes its session had and archives the ones that are due',
  async () => {
    const titan = await othrys.titan()
    const own = `titans/${titan.id}.md`
    const archive = `archive/titans/${titan.id}.md`
    const worked = await addProject({
      titan,
      name: 'limits-worked',
      card: 'limits-worked-card',
    })
    const resting = await addProject({
      titan,
      name: 'limits-resting',
      card: 'limits-resting-card',
    })
    const recent = '2026-12-07'
    const aged = '2026-11-11'
    const nextDay = '2026-12-11'
    const restingLines = [
      '# Project limits-resting',
      '',
      `- A resting project keeps this. <!--a:${aged}/9-->`,
    ]
    write({
      file: 'owner.md',
      lines: [
        '# Owner',
        '',
        '## Preferences',
        '',
        '- A permanent rule.',
        `- Confirmed too long ago. <!--a:${aged}-->`,
        '',
        '## Know-how',
        '',
        '- Confirmed in time. <!--a:2026-11-12-->',
      ],
    })
    write({
      file: own,
      lines: [
        '# Titan',
        '',
        `- Unused for the tenth time. <!--a:${recent}/9-->`,
        `- Unused for the ninth time. <!--a:${recent}/8-->`,
        '- Holds until version 9. <!--p:2026-12-04-->',
        '- Holds until version 10. <!--p:2026-12-05-->',
        '- A permanent rule with parts:',
        `  - one part is dated. <!--a:${aged}-->`,
        `- Used in this pass. <!--a:${recent}/9-->`,
      ],
    })
    write({
      file: worked,
      lines: [`- First pass without it. <!--p:${recent}-->`],
    })
    write({
      file: resting,
      lines: restingLines,
    })
    write({
      file: 'workers.md',
      lines: [
        `- Only workers see its use. <!--a:${recent}/9-->`,
        `- An old rule for workers. <!--a:${aged}-->`,
      ],
    })
    write({
      file: archive,
      lines: [
        '# Archive',
        '',
        `## titans/${titan.id}/memory.md`,
        '',
        '- An earlier note.',
        '',
        '## Something else',
        '',
        '- Another note.',
      ],
    })

    await titan.chat({ text: 'Use limits-worked notes' })
    await until({
      what: 'the project notes reach the session before inscribe',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })
    const pass = await start({ titan })
    write({
      file: own,
      lines: read({ file: own }).trimEnd()
        .split('\n')
        .map(line => line.includes('Used in this pass') ? `- Used in this pass. <!--a:${TODAY}/9-->` : line),
    })
    clock.set({ at: `${nextDay}T12:00:00.000Z` })
    const finished = await titan.owner({ args: finishArgs({ pass }) })
    const afterPass = {
      owner: read({ file: 'owner.md' }),
      own: read({ file: own }),
      worked: read({ file: worked }),
      resting: read({ file: resting }),
      workers: read({ file: 'workers.md' }),
    }
    expect(afterPass).toEqual({
      owner: '# Owner\n\n## Preferences\n\n- A permanent rule.\n\n## Know-how\n\n- Confirmed in time. <!--a:2026-11-12/1-->\n',
      own: `# Titan\n\n- Unused for the ninth time. <!--a:${recent}/9-->\n- Holds until version 10. <!--p:2026-12-05/1-->\n- A permanent rule with parts:\n  - one part is dated. <!--a:${aged}-->\n- Used in this pass. <!--a:${TODAY}-->\n`,
      worked: `- First pass without it. <!--p:${recent}/1-->\n`,
      resting: `${restingLines.join('\n')}\n`,
      workers: `- Only workers see its use. <!--a:${recent}/9-->\n`,
    })
    expect(read({ file: archive })).toBe([
      '# Archive',
      '',
      `## titans/${titan.id}/memory.md`,
      '',
      '- An earlier note.',
      `- Unused for the tenth time. <!--a:${recent}/10--> (archived ${nextDay}: unused for 10 passes)`,
      `- Holds until version 9. <!--p:2026-12-04/1--> (archived ${nextDay}: unconfirmed for 7 days)`,
      '',
      '## Something else',
      '',
      '- Another note.',
      '',
    ].join('\n'))
    const shared = read({ file: 'archive.md' })
    expect(shared).toContain('## owner.md\n\n- Confirmed too long ago.')
    expect(shared).toContain('## workers.md\n\n- An old rule for workers.')
    expect(finished.archived).toHaveLength(4)
    expect(finished.archived).toContainEqual({
      file: `titans/${titan.id}/memory.md`,
      note: `- Unused for the tenth time. <!--a:${recent}/10-->`,
      why: 'unused for 10 passes',
    })

    await titan.owner({
      args: [
        ...finishArgs({ pass }),
        '--event-id',
        'limits-finished-again',
      ],
    })
    expect(read({ file: own })).toBe(afterPass.own)
  },
)

test(
  'over a limit the oldest aging notes leave until the files fit, and permanent and perishable ones stay',
  async () => {
    const titan = await othrys.titan()
    const own = `titans/${titan.id}.md`
    const filler = 'x'.repeat(300)
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.memoryTokens = 350
      },
    })
    write({
      file: 'owner.md',
      lines: [
        `- Permanent ${filler}`,
        `- Oldest ${filler} <!--a:2026-12-01-->`,
      ],
    })
    write({
      file: own,
      lines: [
        `- Newest ${filler} <!--a:2026-12-08-->`,
        `- Second ${filler} <!--a:2026-12-05-->`,
        `- Perishable ${filler} <!--p:2026-12-04-->`,
      ],
    })

    const pass = await start({ titan })
    expect(pass.memory).toContainEqual(
      {
        files: [
          'memory/owner.md',
          `titans/${titan.id}/memory.md`,
        ],
        tokens: 519,
        limit: 350,
        over: true,
        setting: `titans.${titan.id}.memoryTokens`,
      },
    )
    const finished = await titan.owner({ args: finishArgs({ pass }) })
    expect(finished.memory).toContainEqual(expect.objectContaining(
      {
        tokens: 313,
        over: false,
      },
    ))
    expect(read({ file: 'owner.md' })).toBe(`- Permanent ${filler}\n`)
    expect(read({ file: own })).toContain('- Newest')
    expect(read({ file: own })).toContain('- Perishable')
    expect(read({ file: own })).not.toContain('- Second')
    expect(read({ file: 'archive.md' })).toContain('- Oldest')
    expect(read({ file: `archive/titans/${titan.id}.md` })).toContain('- Second')
  },
)

test(
  'a pass over a limit changes nothing and cannot finish until a card asks the owner about a note it quotes, or the limit is raised',
  async () => {
    const titan = await othrys.titan()
    const card = 'limits-asking-card'
    const file = await addProject({
      titan,
      name: 'limits-asking',
      card,
    })
    const setLimit = ({ tokens }: { tokens: number }) => editSettings({
      change: ({ document }) => {
        document.projects['limits-asking']!.memoryTokens = tokens
      },
    })
    setLimit({ tokens: 100 })
    const lines = [
      `- The release waits for a green run on every platform. ${'x'.repeat(400)}`,
      '- Use pnpm',
      '- An aging note. <!--a:2026-12-08-->',
    ]
    write({
      file,
      lines,
    })

    const pass = await start({ titan })
    const refusal = await titan.ownerRefused({ args: finishArgs({ pass }) })
    expect(refusal.error).toContain('projects/limits-asking/memory.md')
    expect(refusal.error).toContain('of 100 estimated tokens')
    expect(refusal.help?.join('\n')).toContain('projects.limits-asking.memoryTokens')
    expect(read({ file })).toBe(`${lines.join('\n')}\n`)
    expect(read({ file: `archive/titans/${titan.id}.md` })).toBe('')

    await askOwner({
      titan,
      task: card,
      text: 'Use pnpm 10 or 11 for the release?',
    })
    expect(await titan.ownerRefused({ args: finishArgs({ pass }) })).toMatchObject({ code: 'CONFLICT' })

    await askOwner({
      titan,
      task: card,
      text: 'Raise the limit, trim or move this? "The release waits for a green run on every platform."',
    })
    const finished = await titan.owner({ args: finishArgs({ pass }) })
    expect(finished.memory).toContainEqual(expect.objectContaining({
      files: ['projects/limits-asking/memory.md'],
      over: true,
    }))
    expect(read({ file })).toBe(`${lines[0]}\n${lines[1]}\n`)

    await titan.owner({
      args: [
        'outcome',
        card,
        'done',
      ],
    })
    const next = await start({ titan })
    expect(await titan.ownerRefused({ args: finishArgs({ pass: next }) })).toMatchObject({ code: 'CONFLICT' })
    setLimit({ tokens: 200 })
    await titan.owner({ args: finishArgs({ pass: next }) })
  },
)

test(
  'shared worker notes have one global limit, archive oldest notes and reuse a pending owner question across Titans',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'worker-limit-question',
        '--title',
        'Shorten shared worker notes',
      ],
    })
    write({
      file: 'workers.md',
      lines: ['- Use a separate scratch home for every test.'],
    })
    const initial = await start({ titan })
    expect(initial.memory).toContainEqual(expect.objectContaining({
      files: ['memory/workers.md'],
      limit: 5000,
      over: false,
      setting: 'global.workersMemoryTokens',
    }))
    await titan.owner({ args: finishArgs({ pass: initial }) })
    editSettings({
      change: ({ document }) => {
        document.global.workersMemoryTokens = 100
      },
    })
    const permanent = `- Every worker must use its own scratch home and leave the owner files alone. ${'x'.repeat(400)}`
    write({
      file: 'workers.md',
      lines: [
        permanent,
        '- An older worker rule. <!--a:2026-12-05-->',
      ],
    })
    const pass = await start({ titan })
    const refused = await titan.ownerRefused({ args: finishArgs({ pass }) })
    expect(refused.error).toContain('memory/workers.md')
    expect(refused.help?.join('\n')).toContain('global.workersMemoryTokens')
    await askOwner({
      titan,
      task: 'worker-limit-question',
      text: 'Unrelated worker question about making tea.',
    })
    const otherPass = await start({ titan: other })
    expect(await other.ownerRefused({ args: finishArgs({ pass: otherPass }) })).toMatchObject({ code: 'CONFLICT' })
    await askOwner({
      titan,
      task: 'worker-limit-question',
      text: 'Raise, trim or move "Every worker must use its own scratch home and leave the owner files alone."?',
    })
    const finished = await other.owner({ args: finishArgs({ pass: otherPass }) })
    expect(finished.memory).toContainEqual(expect.objectContaining({
      files: ['memory/workers.md'],
      over: true,
    }))
    expect(read({ file: 'workers.md' })).toBe(`${permanent}\n`)
    expect(read({ file: 'archive.md' })).toContain('An older worker rule.')
    await titan.owner({
      args: [
        'outcome',
        'worker-limit-question',
        'done',
      ],
    })
    expect(await titan.ownerRefused({ args: finishArgs({ pass }) })).toMatchObject({ code: 'CONFLICT' })
    editSettings({
      change: ({ document }) => {
        document.global.workersMemoryTokens = 200
      },
    })
    expect((await titan.owner({ args: finishArgs({ pass }) })).memory)
      .toContainEqual(expect.objectContaining({
        files: ['memory/workers.md'],
        limit: 200,
        over: false,
      }))

    editSettings({
      change: ({ document }) => {
        document.global.workersMemoryTokens = 100
      },
    })
    write({
      file: 'workers.md',
      lines: [
        '- Keep scratch data isolated.',
        `- Old worker note ${'a'.repeat(300)} <!--a:2026-12-01-->`,
        '- New worker note. <!--a:2026-12-08-->',
      ],
    })
    const archivePass = await start({ titan: other })
    await other.owner({ args: finishArgs({ pass: archivePass }) })
    expect(read({ file: 'workers.md' })).not.toContain('Old worker note')
    expect(read({ file: 'workers.md' })).toContain('New worker note. <!--a:2026-12-08-->')
    expect(read({ file: 'archive.md' })).toContain('oldest note over the limit')

    const gone = await othrys.titan()
    await gone.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'removed-worker-question',
        '--title',
        'Shorten shared worker notes before removal',
      ],
    })
    const kept = `- Never share one scratch home between two workers, and keep the owner files untouched. ${'y'.repeat(400)}`
    write({
      file: 'workers.md',
      lines: [kept],
    })
    await askOwner({
      titan: gone,
      task: 'removed-worker-question',
      text: 'Raise, trim or move "Never share one scratch home between two workers"?',
    })
    const covered = await start({ titan: other })
    await other.owner({ args: finishArgs({ pass: covered }) })
    await titan.owner({
      args: [
        'titan',
        'remove',
        gone.id,
      ],
    })
    const uncovered = await start({ titan: other })
    expect(await other.ownerRefused({ args: finishArgs({ pass: uncovered }) })).toMatchObject({ code: 'CONFLICT' })
    expect(read({ file: 'workers.md' })).toBe(`${kept}\n`)
  },
)
