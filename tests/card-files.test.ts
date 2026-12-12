import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { readSavedStateWithHistory, snapshotFromStateFiles } from '#core/card-files.ts'
import { nativeHome } from '#core/native-home.ts'
import { reduceNative, type NativeState } from '#core/native-state.ts'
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

    const {
      accepted,
      ...restored
    } = readSavedStateWithHistory({ dir }) as NativeState & { accepted: Record<string, number[]> }
    expect(restored.card?.title).toBe('Files two')
    expect(restored).toEqual(JSON.parse(JSON.stringify(saved)))
    expect(accepted).toEqual(Object.fromEntries([
      ...home.files.saved({
        titan: titan.id,
        task: id,
      })!.accepted,
    ].map(([
      entry,
      fact,
    ]) => [
      entry,
      [
        fact.n,
        fact.at,
        fact.digest,
      ],
    ])))
    expect(runtime.stateHash).toBe(createHash('sha1').update(`${text.trimEnd()}\n${JSON.stringify({
      positions: runtime.positions,
      worker: runtime.worker,
      workerIdentity: runtime.workerIdentity,
    })}`)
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

    expect(JSON.parse(JSON.stringify(rebuilt))).toEqual(restored)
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
  'a Titan message goes to its append-only file and state.json keeps only a pointer to it',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Hello Titan files',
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
    expect(state.fields.titanMessages).toEqual([])
    expect(state.histories['fields.titanMessages'].count).toBeGreaterThan(0)
    expect(read({
      dir,
      name: 'fields.titanMessages.jsonl',
    })).toContain('Hello Titan files')
    expect(readSavedStateWithHistory({ dir }).fields?.titanMessages?.at(-1)?.text).toBe('Hello Titan files')
    expect(JSON.parse(read({
      dir,
      name: 'runtime.json',
    })).positions.titan.n).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(64 * 1024)
  },
)

test(
  'a history cut short by a crash is repaired by the next write and lines past the pointer are not read',
  async () => {
    const titan = await app.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Torn',
      ],
    })
    const id = created.card.id as string
    const ask = ({ question }: { question: string }) => titan.owner({
      args: [
        'task',
        'ask',
        id,
        '--to',
        'owner',
        '--question',
        question,
      ],
    })
    await ask({ question: 'First?' })
    const dir = nativeHome().files.locateTask({ task: id })!.dir
    const file = join(
      dir,
      'card.asks.jsonl',
    )
    const pointed = JSON.parse(read({
      dir,
      name: 'state.json',
    })).histories['card.asks'].prefixBytes
    appendFileSync(
      file,
      '[0,{"id":"stray","question":"Unpublished?"}]\n[2,{"id":"cut sho',
    )

    expect(readSavedStateWithHistory({ dir }).card?.asks?.map(item => item.question)).toEqual(['First?'])
    expect(statSync(file).size).toBeGreaterThan(pointed)

    await app.restart({})
    await ask({ question: 'Second?' })

    const asks = readSavedStateWithHistory({ dir }).card?.asks
    expect(asks?.map(item => item.question)).toEqual([
      'First?',
      'Second?',
    ])
    expect(readFileSync(
      file,
      'utf8',
    )).not.toContain('cut sho')
  },
)

test(
  'without snapshot.json the state files start a card and a card with a broken pair is rebuilt from its log',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Persist Titan state for recovery',
      ],
    })
    const make = async ({ title }: { title: string }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        title,
      ],
    })).card.id as string
    const trusted = await make({ title: 'From files' })
    const broken = await make({ title: 'From log' })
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
    const home = join(
      copy,
      'titans',
      titan.id,
    )
    rmSync(
      join(
        home,
        'snapshot.json',
      ),
      { force: true },
    )
    const brokenDir = join(
      home,
      'tasks',
      broken,
    )
    const brokenState = join(
      brokenDir,
      'state.json',
    )
    const savedState = readFileSync(brokenState)
    rmSync(brokenState)
    const trustedLog = join(
      home,
      'tasks',
      trusted,
      'task.log',
    )
    const lines = readFileSync(
      trustedLog,
      'utf8',
    ).split('\n')
    const createdLineBytes = Buffer.byteLength(lines[0] ?? '')
    lines[0] = '!'.repeat(createdLineBytes)
    writeFileSync(
      trustedLog,
      lines.join('\n'),
    )
    type Recovery = { snapshotFromStateFiles?: typeof snapshotFromStateFiles }
    const load = ({ snapshotFromStateFiles }: Recovery) => loadFileMemory({
      home: copy,
      reducers: {
        reduceTitan: reduceNative,
        reduceTask: reduceNative,
      },
      snapshotFromStateFiles,
    }).get(titan.id)!.tasks

    const fromFiles = load({ snapshotFromStateFiles })
    expect(fromFiles.get(trusted)?.issue).toBeUndefined()
    expect(fromFiles.get(trusted)?.value?.card?.title).toBe('From files')
    expect(fromFiles.get(broken)?.value?.card?.title).toBe('From log')

    writeFileSync(
      brokenState,
      savedState,
    )
    const brokenRuntime = join(
      brokenDir,
      'runtime.json',
    )
    const runtime = JSON.parse(read({
      dir: brokenDir,
      name: 'runtime.json',
    }))
    writeFileSync(
      brokenRuntime,
      JSON.stringify({
        ...runtime,
        worker: -1,
      }),
    )

    const fromInvalidOffset = load({ snapshotFromStateFiles })
    expect(fromInvalidOffset.get(trusted)?.value?.card?.title).toBe('From files')
    expect(fromInvalidOffset.get(broken)?.worker).toBe(0)

    writeFileSync(
      brokenRuntime,
      JSON.stringify({
        ...runtime,
        positions: {
          ...runtime.positions,
          task: {
            ...runtime.positions.task,
            n: runtime.positions.task.n + 1,
          },
        },
      }),
    )

    const fromInvalidPosition = load({ snapshotFromStateFiles })
    expect(fromInvalidPosition.get(broken)?.position.n).toBe(fromFiles.get(broken)?.position.n)

    rmSync(join(
      home,
      'state.json',
    ))
    const fromLogs = load({ snapshotFromStateFiles })
    expect(fromLogs.get(trusted)?.issue).toBeDefined()
    expect(fromLogs.get(broken)?.value?.card?.title).toBe('From log')
  },
)

test(
  'a plausible worker offset that does not belong to its state file sends the card back to its log',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Persist Titan state for recovery',
      ],
    })
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Bound',
      ],
    })).card.id as string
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
    const home = join(
      copy,
      'titans',
      titan.id,
    )
    rmSync(
      join(
        home,
        'snapshot.json',
      ),
      { force: true },
    )
    const runtimePath = join(
      home,
      'tasks',
      task,
      'runtime.json',
    )
    const runtime = JSON.parse(readFileSync(
      runtimePath,
      'utf8',
    ))
    const taskLog = join(
      home,
      'tasks',
      task,
      'task.log',
    )
    const lines = readFileSync(
      taskLog,
      'utf8',
    ).split('\n')
    lines[0] = '!'.repeat(Buffer.byteLength(lines[0] ?? ''))
    writeFileSync(
      taskLog,
      lines.join('\n'),
    )
    const load = () => loadFileMemory({
      home: copy,
      reducers: {
        reduceTitan: reduceNative,
        reduceTask: reduceNative,
      },
      snapshotFromStateFiles,
    }).get(titan.id)?.tasks.get(task)

    expect(load()?.value?.card?.title).toBe('Bound')

    writeFileSync(
      runtimePath,
      JSON.stringify({
        ...runtime,
        worker: runtime.worker + 7,
      }),
    )

    expect(load()?.issue).toBeDefined()
  },
)
