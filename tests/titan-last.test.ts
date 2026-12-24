import { beforeAll, expect, test } from 'vitest'
import { titanIds } from '#core/home-migration.ts'
import { loadTitan } from '#core/store.ts'
import { readMemory, saveMemory } from '#memory/files.ts'
import { editSettings, savedSettings } from './setup/settings-file.ts'
import { startOthrys, type Othrys, type Titan } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const remove = ({ titan }: { titan: Titan }) => titan.owner({
  args: [
    'titan',
    'remove',
    titan.id,
  ],
})

async function onlyTitan() {
  const [
    kept,
    ...others
  ] = await Promise.all(titanIds().map(id => othrys.titan({
    id,
    create: false,
  })))

  for (const titan of others) {
    await remove({ titan })
  }

  return kept!
}

test(
  'removing the last Titan leaves a fresh one with its polis and agent, keeps the polis and its memory file, and the fresh one answers after a restart',
  async () => {
    const last = await onlyTitan()
    editSettings({
      change: ({ document }) => {
        document.poleis = {
          side: {
            folders: [last.folder({ name: 'side' })],
            accounts: [
              'claude:test',
              'codex:test',
            ],
          },
        }
      },
    })
    saveMemory({
      file: 'poleis/side.md',
      text: 'The side comes second.',
    })
    const { poleis } = savedSettings()
    await last.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'side',
      ],
    })
    await last.owner({
      args: [
        'task',
        'create',
        '--title',
        'Gone with its Titan',
        '--no-start',
      ],
    })
    const page = await last.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          effort: 'high',
        }),
      ],
    })
    page.close()
    const { agent } = loadTitan({ titanId: last.id }).state.config!.titan
    expect(agent).toMatchObject({
      harness: 'codex',
      effort: 'high',
    })

    const removal = await remove({ titan: last })
    expect(removal.removed).toBe(last.id)

    const [
      freshId,
      ...others
    ] = titanIds()
    expect(others).toEqual([])
    expect(freshId).not.toBe(last.id)

    const afterRemoval = savedSettings()
    expect(afterRemoval.poleis).toEqual(poleis)
    expect(afterRemoval.titans[freshId!]?.polis).toBe('side')
    expect(readMemory({ file: 'poleis/side.md' })).toBe('The side comes second.')

    const freshState = loadTitan({ titanId: freshId! }).state
    expect(freshState.config?.name).toBeTruthy()
    expect(freshState.config?.polis).toBe('side')
    expect(freshState.config?.titan.agent).toEqual(agent)
    expect(Object.values(freshState.cards).map(card => card.title)).not.toContain('Gone with its Titan')

    await othrys.restart()
    const answering = await othrys.titan({
      id: freshId!,
      create: false,
    })
    await answering.chat({ text: 'Are you there?' })
  },
)

test(
  'removing every Titan at the same time still leaves one',
  async () => {
    const titans = [
      await onlyTitan(),
      await othrys.titan(),
    ]
    await Promise.allSettled(titans.map(titan => remove({ titan })))

    expect(titanIds().filter(titanId =>
      !loadTitan({ titanId }).state.config?.removing)).not.toEqual([])
  },
)
