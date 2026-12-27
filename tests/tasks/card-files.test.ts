// Runs for: apps/server/app, apps/server/connection, apps/server/store, apps/server/tasks
import { taskFolder } from '../setup/task-folder.ts'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { readSavedStateWithHistory, readSavedMemory, writeCardFiles } from '#tasks/card-files.ts'
import { nativeHome } from '#store/native-home.ts'
import { reduceNative, type NativeState } from '#store/native-state.ts'
import { loadFileMemory } from '#store/file-memory.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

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
  'the logs alone rebuild what the state file of a card holds',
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
    const { dir } = nativeHome().files.locateTask({ task: id })!
    const saved = readSavedStateWithHistory({ dir }) as NativeState & { accepted?: unknown }
    delete saved.accepted
    expect(saved.card?.title).toBe('Files two')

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
    const rebuilt = loadFileMemory({
      home: copy,
      reducers: {
        reduceTitan: reduceNative,
        reduceTask: reduceNative,
      },
    }).get(titan.id)!.tasks.get(id)!.value

    expect(JSON.parse(JSON.stringify(rebuilt))).toEqual(saved)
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

    expect(readFileSync(path)).toEqual(first)
  },
)

test(
  'a history cut short by a crash is repaired by the next write and lines past the pointer are not read',
  async () => {
    const titan = await app.titan()
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--text',
        text,
      ],
    })
    await send({ text: 'First intent' })
    const dir = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
    )
    const file = join(
      dir,
      'fields.titanMessages.jsonl',
    )
    const pointed = JSON.parse(read({
      dir,
      name: 'state.json',
    })).histories['fields.titanMessages'].prefixBytes
    appendFileSync(
      file,
      '[0,{"id":"stray","text":"Unpublished intent"}]\n[2,{"id":"cut sho',
    )

    expect(readSavedStateWithHistory({ dir }).fields?.titanMessages?.map(item => item.text)).toEqual(['First intent'])
    expect(statSync(file).size).toBeGreaterThan(pointed)

    await app.restart({})
    await send({ text: 'Second intent' })

    const messages = readSavedStateWithHistory({ dir }).fields?.titanMessages
    expect(messages?.map(item => item.text)).toEqual([
      'First intent',
      'Second intent',
    ])
    expect(readFileSync(
      file,
      'utf8',
    )).not.toContain('cut sho')
  },
)

test(
  'the state files start a card, and a card whose files do not belong together is rebuilt from its log',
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
    const brokenDir = taskFolder({
      home: copy,
      task: broken,
    })
    const brokenState = join(
      brokenDir,
      'state.json',
    )
    const savedState = readFileSync(brokenState)
    rmSync(brokenState)
    const trustedLog = join(
      taskFolder({
        home: copy,
        task: trusted,
      }),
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
    type Recovery = { readSavedMemory?: typeof readSavedMemory }
    const load = ({ readSavedMemory }: Recovery) => loadFileMemory({
      home: copy,
      reducers: {
        reduceTitan: reduceNative,
        reduceTask: reduceNative,
      },
      readSavedMemory,
    }).get(titan.id)!.tasks

    const fromFiles = load({ readSavedMemory })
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

    const fromInvalidOffset = load({ readSavedMemory })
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

    const fromInvalidPosition = load({ readSavedMemory })
    expect(fromInvalidPosition.get(broken)?.position.n).toBe(fromFiles.get(broken)?.position.n)

    const trustedRuntime = join(
      dirname(trustedLog),
      'runtime.json',
    )
    const trustedRuntimeText = readFileSync(
      trustedRuntime,
      'utf8',
    )
    const trustedValues = JSON.parse(trustedRuntimeText)
    writeFileSync(
      trustedRuntime,
      JSON.stringify({
        ...trustedValues,
        worker: trustedValues.worker + 7,
      }),
    )
    expect(load({ readSavedMemory }).get(trusted)?.issue).toBeDefined()
    writeFileSync(
      trustedRuntime,
      trustedRuntimeText,
    )

    rmSync(join(
      home,
      'state.json',
    ))
    const fromLogs = load({ readSavedMemory })
    expect(fromLogs.get(trusted)?.issue).toBeDefined()
    expect(fromLogs.get(broken)?.value?.card?.title).toBe('From log')
  },
)

test(
  'a card starts from its state files also when its log ends in a state line or a chat line',
  async () => {
    const titan = await app.titan()
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Ends in a state line',
      ],
    })).card.id as string
    await titan.owner({
      args: [
        'send',
        '--task',
        task,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Choose a result',
      ],
    })
    const { dir } = nativeHome().files.locateTask({ task })!
    const lastLine = () => JSON.parse(read({
      dir,
      name: 'task.log',
    }).trimEnd()
      .split('\n')
      .at(-1)!) as {
      t: string
      n: number
    }
    await until({
      what: 'the owner wait to be saved as a state line',
      check: () => lastLine().t === 'state',
    })

    const startsFromFiles = () => {
      writeCardFiles({
        home: nativeHome(),
        task,
        written: new Map(),
      })
      expect(JSON.parse(read({
        dir,
        name: 'runtime.json',
      })).positions.task.n).toBe(lastLine().n)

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
      const logPath = join(
        taskFolder({
          home: copy,
          task,
        }),
        'task.log',
      )
      const [
        created,
        ...rest
      ] = readFileSync(
        logPath,
        'utf8',
      ).split('\n')
      writeFileSync(
        logPath,
        [
          '!'.repeat(Buffer.byteLength(created!)),
          ...rest,
        ].join('\n'),
      )
      const loaded = loadFileMemory({
        home: copy,
        reducers: {
          reduceTitan: reduceNative,
          reduceTask: reduceNative,
        },
        readSavedMemory,
      }).get(titan.id)!.tasks.get(task)

      expect(loaded?.issue).toBeUndefined()
      expect(loaded?.value?.card?.title).toBe('Ends in a state line')
    }

    startsFromFiles()

    await nativeHome().files.change({
      decide: () => [
        {
          titan: titan.id,
          task,
          facts: [
            {
              t: 'chat',
              id: 'chat-at-the-end',
              at: '2026-01-05T10:00:00.000Z',
              by: 'daemon',
              kind: 'agent',
              text: 'I am done.',
            },
          ],
        },
      ],
    })
    expect(lastLine().t).toBe('chat')
    startsFromFiles()
  },
)

test(
  'old card files rebuild an owner wait from unchanged logs',
  async () => {
    const titan = await app.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Old owner wait',
      ],
    })
    const task = created.card.id as string
    await titan.owner({
      args: [
        'send',
        '--task',
        task,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Choose a result',
      ],
    })
    const home = process.env.OTHRYS_HOME!
    const taskDir = taskFolder({
      home,
      task,
    })
    const before = await until({
      what: 'the owner wait to be saved as a state line after the command answered',
      check: () => {
        const text = read({
          dir: taskDir,
          name: 'task.log',
        })
        const last = JSON.parse(text.trimEnd().split('\n')
          .at(-1)!) as { t: string }

        return last.t === 'state' && text
      },
    })
    await app.restart({
      whileStopped: () => {
        const state = JSON.parse(read({
          dir: taskDir,
          name: 'state.json',
        }))
        state.card.needsYou = null
        const text = JSON.stringify(state)
        const runtime = JSON.parse(read({
          dir: taskDir,
          name: 'runtime.json',
        }))
        const recovery = {
          positions: runtime.positions,
          worker: runtime.worker,
          workerIdentity: runtime.workerIdentity,
        }
        writeFileSync(
          join(
            taskDir,
            'state.json',
          ),
          text,
        )
        writeFileSync(
          join(
            taskDir,
            'runtime.json',
          ),
          JSON.stringify({
            ...runtime,
            version: 1,
            stateHash: createHash('sha1').update(`${text}\n${JSON.stringify(recovery)}`)
              .digest('hex'),
          }),
        )
      },
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task,
        '--full',
      ],
    })
    expect(shown.task.needsYou).toMatchObject({
      audience: 'owner',
      text: 'Choose a result',
    })
    expect(read({
      dir: taskDir,
      name: 'task.log',
    })).toBe(before)
  },
)
