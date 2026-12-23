import { beforeAll, expect, test } from 'vitest'
import { titanIds } from '#core/home-migration.ts'
import { loadTitan } from '#core/store.ts'
import { startOthrys, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'removing the last Titan leaves a fresh one with its polis and agent, which still answers after a restart',
  async () => {
    const last = await othrys.titan({
      id: 'default',
      create: false,
    })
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

    const removal = await last.owner({
      args: [
        'titan',
        'remove',
        last.id,
      ],
    })
    expect(removal.removed).toBe(last.id)

    const [
      freshId,
      ...others
    ] = titanIds()
    expect(others).toEqual([])
    expect(freshId).not.toBe(last.id)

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
