import { withWriter } from '#core/writer.ts'
import { loadTitan } from '#core/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { saveNotesNotice } from '#upgrade/notes-notice.ts'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

const notes = ({ agents }: { agents: string }) => `Boards open at once.

## New

- **Faster boards.** Opening a board is quicker. (2026-12-20, #1)

## Upgrade notes

- Stop the server before upgrading. (2026-12-20, #1)

<details><summary>For agents</summary>

${agents}

</details>

### Downloads

- [Mac DMG](https://example.test/dmg)

On Mac, drag Othrys into Applications and open it once.
`

const releases = [
  {
    tag_name: 'v0.4.0',
    body: notes({ agents: '- Update or restart running workers: their instructions changed.\n- `task show` now prints the cost.' }),
  },
  {
    tag_name: 'v0.3.1',
    body: '**Othrys 0.3.1: notes by hand**\n\n- **Hand notes.** (#0)\n\n### For agents\n\n- Older releases keep a For agents heading.\n\n### Downloads\n\n- [Mac DMG](https://example.test/dmg)\n',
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
    expect(String(latest.notes)).not.toContain('drag Othrys')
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
      'v0.3.1',
      'v0.3.0',
    ])
    expect(String(agents.notes)).toContain('Update or restart running workers')
    expect(String(agents.notes)).not.toContain('</details>')
    expect(String(agents.notes)).toContain('v0.3.1\n- Older releases keep a For agents heading.')
    expect(String(agents.notes)).not.toContain('Faster boards.')
    expect(String(agents.notes)).not.toContain('Hand notes.')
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
  'an upgrade posts its For agents notes in every Titan\'s chat once the server restarts, and says when it cannot read them',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const upgradeNotes = ({
      titanId,
      version,
    }: {
      titanId: string
      version: string
    }) => until({
      what: `the ${version} upgrade notes in Titan ${titanId}'s chat`,
      check: () => (loadTitan({ titanId }).state.titanMessages ?? []).find(message => message.id === `upgrade-notes:${version}`)?.text,
    })

    saveNotesNotice({ version: 'v0.4.0' })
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

    const text = await upgradeNotes({
      titanId: titan.id,
      version: 'v0.4.0',
    })
    expect(text).toBe('Othrys upgraded to v0.4.0. For agents:\n- Update or restart running workers: their instructions changed.\n- `task show` now prints the cost.')
    const notes = loadTitan({ titanId: titan.id }).state.contextNotes ?? []
    expect(notes.map(note => note.text)).toContain(text)
    expect(await upgradeNotes({
      titanId: other.id,
      version: 'v0.4.0',
    })).toBe(text)

    saveNotesNotice({ version: 'v0.5.0' })
    await othrys.restart()

    expect(await upgradeNotes({
      titanId: titan.id,
      version: 'v0.5.0',
    })).toMatch(/^Othrys upgraded to v0\.5\.0\. Could not read its For agents notes: [\s\S]+\. Run `othrys changelog --agents`\.$/)
  },
)
