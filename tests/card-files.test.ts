import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { readSavedStateWithHistory } from '#core/card-files.ts'
import { nativeHome } from '#core/native-home.ts'
import { reduceNative } from '#core/native-state.ts'
import { loadFileMemory } from '#store/file-memory.ts'
import { startOthrys, type Othrys } from './setup/othrys.ts'

const read = ({
  dir,
  name,
}: {
  dir: string
  name: string
}) => readFileSync(
  join(
    dir,
    name,
  ),
  'utf8',
)

let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

test(
  'each card has a state file equal to its saved state, which its logs alone rebuild',
  async () => {
    const titan = await app.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Files one',
      ],
    })
    const id = created.card.id as string
    await titan.owner({
      args: [
        'task',
        'rename',
        id,
        '--title',
        'Files two',
      ],
    })
    const home = nativeHome()
    const dir = home.files.locateTask({ task: id })!.dir
    const saved = home.files.value({
      titan: titan.id,
      task: id,
    })!.state
    const runtime = JSON.parse(read({
      dir,
      name: 'runtime.json',
    }))
    const text = read({
      dir,
      name: 'state.json',
    })

    const restored = readSavedStateWithHistory({ dir })
    expect(restored.card?.title).toBe('Files two')
    expect(restored).toEqual(JSON.parse(JSON.stringify(saved)))
    expect(runtime.stateHash).toBe(createHash('sha1').update(text.trimEnd())
      .digest('hex'))
    expect(runtime.positions.task.n).toBeGreaterThan(1)

    const copy = mkdtempSync(join(
      tmpdir(),
      'card-files-',
    ))
    onTestFinished(() => rmSync(
      copy,
      {
        recursive: true,
        force: true,
      },
    ))
    cpSync(
      process.env.OTHRYS_HOME!,
      copy,
      { recursive: true },
    )
    rmSync(
      join(
        copy,
        'titans',
        titan.id,
        'snapshot.json',
      ),
      { force: true },
    )
    const rebuilt = loadFileMemory({
      home: copy,
      reducers: {
        reduceTitan: reduceNative,
        reduceTask: reduceNative,
      },
    }).get(titan.id)!.tasks.get(id)!.value

    expect(JSON.parse(JSON.stringify(rebuilt))).toEqual(readSavedStateWithHistory({ dir }))
  },
)

test(
  'the numbers of old events are saved once and a restart leaves that file alone',
  async () => {
    const titan = await app.titan()
    const path = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'numbers.log',
    )
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Before the file',
      ],
    })
    await app.restart({})
    const first = readFileSync(path)
    const inode = statSync(path).ino
    expect(first.length).toBeGreaterThan(0)

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'After the file',
      ],
    })
    await app.restart({})

    expect(statSync(path).ino).toBe(inode)
    expect(readFileSync(path)).toEqual(first)
  },
)

test(
  'what grows with a card stays out of state.json: an ask is kept in an append-only file and read back whole',
  async () => {
    const titan = await app.titan()
    const asked = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Grows',
      ],
    })
    const id = asked.card.id as string
    const ask = await titan.owner({
      args: [
        'task',
        'ask',
        id,
        '--to',
        'owner',
        '--question',
        'Which one?',
      ],
    })
    const dir = nativeHome().files.locateTask({ task: id })!.dir
    const state = () => JSON.parse(read({
      dir,
      name: 'state.json',
    }))
    expect(state().card.asks).toHaveLength(1)

    expect(state().histories['card.asks'].count).toBe(1)
    expect(read({
      dir,
      name: 'card.asks.jsonl',
    }).trim()
      .split('\n')).toHaveLength(1)
    expect(readSavedStateWithHistory({ dir }).card?.asks?.[0]?.id).toBe(ask.ask)
  },
)

test(
  'the Titan has a small state file and keeps its message history in an append-only file',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Titan files',
      ],
    })
    const dir = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
    )
    const state = JSON.parse(read({
      dir,
      name: 'state.json',
    }))
    expect(state.fields.titanMessages ?? []).toEqual([])
    expect(JSON.parse(read({
      dir,
      name: 'runtime.json',
    })).positions.titan.n).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(64 * 1024)
  },
)
