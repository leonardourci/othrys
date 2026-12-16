import { withWriter } from '#core/writer.ts'
import { loadTitan } from '#core/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { agentNotes } from '#upgrade/release-notes.ts'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

const notes = ({
  version,
  agents,
}: {
  version: string
  agents: string
}) => `**Othrys ${version}: faster boards**

- **Faster boards.** Opening a board is quicker. (#1)

### For agents

${agents}

### Downloads

- [Mac DMG](https://example.test/dmg)

### Upgrade notes

Stop the server before upgrading.
`

const releases = [
  {
    tag_name: 'v0.4.0',
    body: notes({
      version: '0.4.0',
      agents: '- Update or restart running workers: their instructions changed.\n- `task show` now prints the cost.',
    }),
  },
  {
    tag_name: 'v0.3.0',
    body: '**Othrys 0.3.0: older**\n\n- **Older.** (#0)\n',
  },
]

beforeAll(async () => {
  const github = mkdtempSync(join(
    tmpdir(),
    'othrys-changelog-github-',
  ))
  mkdirSync(
    join(
      github,
      'leonardourci',
      'othrys',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      github,
      'leonardourci',
      'othrys',
      'releases.json',
    ),
    JSON.stringify(releases),
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  process.env.OTHRYS_GH_AXI = join(
    import.meta.dirname,
    'setup',
    'fixtures',
    'gh-axi.mjs',
  )
  othrys = await startOthrys({})
})

test(
  'othrys changelog prints the latest notes, newer ones with --since, and only For agents with --agents',
  async () => {
    const titan = await othrys.titan()
    const run = ({ args }: { args: string[] }) => titan.owner({
      args: [
        'changelog',
        ...args,
      ],
    })

    const latest = await run({ args: [] })
    expect(String(latest.notes)).toContain('v0.4.0')
    expect(String(latest.notes)).toContain('Faster boards')
    expect(String(latest.notes)).not.toContain('Downloads')
    expect(String(latest.notes)).toContain('Stop the server before upgrading.')

    const agents = await run({
      args: [
        '--since',
        '0.2.0',
        '--agents',
      ],
    })
    expect(agents.releases).toEqual([
      'v0.4.0',
      'v0.3.0',
    ])
    expect(String(agents.notes)).toContain('Update or restart running workers')
    expect(String(agents.notes)).not.toContain('Faster boards.')
    expect(String(agents.notes)).not.toContain('v0.3.0')

    const unknown = await titan.ownerRefused({
      args: [
        'changelog',
        '--since',
        'soon',
      ],
    })
    expect(unknown.code).toBe('VALIDATION_ERROR')

    const none = await run({
      args: [
        '--since',
        '0.4.0',
        '--agents',
      ],
    })
    expect(String(none.notes)).toContain('none: no For agents section')
  },
)

test(
  'a release without a For agents heading has no agent notes, and the section stops at the next heading',
  () => {
    expect(agentNotes({ body: releases[1]!.body })).toBeUndefined()
    expect(agentNotes({ body: releases[0]!.body })).toBe('- Update or restart running workers: their instructions changed.\n- `task show` now prints the cost.')
  },
)

test(
  '/changelog shows the notes in the chat, and an upgrade posts its For agents notes once the server restarts',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        '/changelog',
      ],
    })
    const messages = () => loadTitan({ titanId: titan.id }).state.titanMessages ?? []

    const shown = await until({
      what: 'the release notes in the chat',
      check: () => messages().find(message => message.text.includes('Faster boards')),
    })
    expect(shown.text).not.toContain('Downloads')

    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => writer.append({
        event: {
          v: 1,
          seq: writer.state.seq + 1,
          id: 'upgrade-event',
          actor: 'othrys',
          at: new Date().toISOString(),
          cardId: TITAN_CARD,
          type: 'othrys.upgrade',
          data: {
            id: 'upgrade-1',
            state: 'restarting',
            folder: '~/othrys',
            queuedAt: new Date().toISOString(),
            version: 'v0.4.0',
            steps: [
              {
                step: 'pull',
                state: 'done',
                seconds: 1,
              },
              {
                step: 'restart',
                state: 'running',
                seconds: 0,
              },
            ],
          },
        },
      }),
    })
    await othrys.restart()

    const text = await until({
      what: 'the upgrade notes in the chat',
      check: () => messages().find(message => message.id === 'upgrade-notes:upgrade-1')?.text,
    })
    expect(text).toBe('Othrys upgraded to v0.4.0. For agents:\n- Update or restart running workers: their instructions changed.\n- `task show` now prints the cost.')
  },
)
