import { setImmediate as immediate } from 'node:timers/promises'
import { removeAbandonedSpoolFiles, replaceFile, spoolDir, spoolFiles, spoolNames, withAsyncRegistryLock, withRegistryLock } from '#store/storage.ts'
import { appendFileSync, existsSync, fdatasyncSync, fsyncSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { applyFileFacts, emptyFileSegment } from '#store/file-memory.ts'
import { appendLog, readLog, type LogEntry, type LogFact, type LogPosition } from '#store/log.ts'
import { readSnapshot, writeSnapshot } from '#store/snapshot.ts'
import { createTitanFiles } from '#store/file-home.ts'

vi.hoisted(() => {
  vi.resetModules()
})

vi.mock(
  'node:fs',
  async () => {
    const filesystem = await vi.importActual<typeof import('node:fs')>('node:fs')

    return {
      ...filesystem,
      fdatasyncSync: vi.fn(filesystem.fdatasyncSync),
      fsyncSync: vi.fn(filesystem.fsyncSync),
    }
  },
)

const AT = '2026-11-21T03:00:00.000Z'
const EMPTY: LogPosition = {
  bytes: 0,
  n: 0,
}
const LARGE_MESSAGE = 'Native λ message. '.repeat(5000)

const folder = () => mkdtempSync(join(
  tmpdir(),
  'othrys-file-store-',
))
const message = ({
  id,
  text,
}: {
  id: string
  text: string
}): LogFact => ({
  at: AT,
  by: 'owner',
  t: 'say',
  id,
  text,
})

async function recordSyncs({
  reject,
}: {
  reject?: ({ inode }: { inode: number }) => boolean
} = {}) {
  const filesystem = await vi.importActual<typeof import('node:fs')>('node:fs')
  const synced = new Set<number>()

  // eslint-disable-next-line othrys/object-params -- Node's sync replacement receives a file descriptor.
  const syncFile: typeof filesystem.fsyncSync = fd => {
    const inode = filesystem.fstatSync(fd).ino

    if (reject?.({ inode })) {
      throw Object.assign(
        new Error('directory sync outage'),
        { code: 'EIO' },
      )
    }

    filesystem.fsyncSync(fd)
    synced.add(inode)
  }

  vi.mocked(fsyncSync).mockImplementation(syncFile)

  return {
    synced,
    restore: () => vi.mocked(fsyncSync).mockImplementation(filesystem.fsyncSync),
  }
}

test(
  'an append publishes the new log directory in its parent',
  async () => {
    const parent = folder()
    const syncs = await recordSyncs()

    try {
      appendLog({
        path: join(
          parent,
          'logs/task.log',
        ),
        after: EMPTY,
        entries: [
          message({
            id: 'new',
            text: 'Saved',
          }),
        ],
      })
      expect(syncs.synced.has(statSync(parent).ino)).toBe(true)
      expect(syncs.synced.has(statSync(join(
        parent,
        'logs',
      )).ino)).toBe(true)
    } finally {
      syncs.restore()
    }
  },
)

test(
  'recovery finishes a failed sync of a new log name before returning its position',
  async () => {
    const parent = folder()
    const inode = statSync(parent).ino
    const path = join(
      parent,
      'task.log',
    )
    let outage = true
    const syncs = await recordSyncs({
      reject: ({ inode: current }) => outage && existsSync(path) && current === inode,
    })

    try {
      expect(() => appendLog({
        path,
        after: EMPTY,
        entries: [
          message({
            id: 'uncertain',
            text: 'Saved',
          }),
        ],
      })).toThrow(/sync outage/)
      expect(existsSync(path)).toBe(true)
      outage = false
      syncs.synced.clear()
      expect(readLog({
        path,
        accept: () => undefined,
      }).n).toBe(1)
      expect(syncs.synced.has(inode)).toBe(true)
    } finally {
      syncs.restore()
    }
  },
)

test(
  'retrying Titan creation syncs the home even when its titans directory already exists',
  async () => {
    const home = folder()
    const inode = statSync(home).ino
    let outage = true
    const syncs = await recordSyncs({ reject: ({ inode: current }) => outage && current === inode })
    const creating = {
      home,
      titan: 'a',
      entries: [
        {
          ...message({
            id: 'config',
            text: 'Config',
          }),
          t: 'config',
        },
      ],
    }

    try {
      expect(() => createTitanFiles(creating)).toThrow(/sync outage/)
      expect(existsSync(join(
        home,
        'titans',
      ))).toBe(true)
      outage = false
      syncs.synced.clear()
      expect(createTitanFiles(creating).n).toBe(1)
      expect(syncs.synced.has(inode)).toBe(true)
    } finally {
      syncs.restore()
    }
  },
)

test(
  'a fact that adds something other than plain JSON to the state is refused, wherever it adds it',
  () => {
    const kept = { title: 'Unchanged' }
    const after = ({ change }: { change: object }) => applyFileFacts<object>({
      segment: {
        ...emptyFileSegment<object>(),
        value: {
          kept,
          list: [kept],
          nested: { count: 1 },
        },
      },
      facts: [
        message({
          id: 'changes-state',
          text: 'Change the state',
        }),
      ],
      reduce: ({ state }) => ({
        ...state,
        ...change,
      }),
      path: 'task.log',
      id: 'task',
    }).segment.value

    const change = {
      list: [
        kept,
        { title: 'New' },
      ],
      nested: { count: 2 },
    }
    expect(after({ change })).toEqual({
      kept,
      ...change,
    })

    for (const refused of [
      { added: new Date(0) },
      {
        list: [
          kept,
          undefined,
        ],
      },
      { nested: { count: Number.NaN } },
      {
        nested: {
          count: 1,
          missing: undefined,
        },
      },
    ]) {
      expect(() => after({ change: refused })).toThrow(/plain JSON/)
    }
  },
)

test(
  'facts that change during JSON encoding are refused before a log is created',
  () => {
    const path = join(
      folder(),
      'task.log',
    )
    expect(() => appendLog({
      path,
      after: EMPTY,
      entries: [
        {
          ...message({
            id: 'spoofed',
            text: 'Original',
          }),
          toJSON: () => ({ unexpected: true }),
        },
      ],
    })).toThrow(/plain JSON/)
    expect(existsSync(path)).toBe(false)
  },
)

test(
  'task logs retain native ids and Unicode while resuming at a saved byte position',
  () => {
    const path = join(
      folder(),
      'task.log',
    )
    const first = message({
      id: 'm_native-user-input',
      text: 'Owner words',
    })
    const saved = appendLog({
      path,
      after: EMPTY,
      entries: [first],
    })
    const entries = [
      message({
        id: 'm_native-user-followup',
        text: LARGE_MESSAGE,
      }),
      message({
        id: 'm_native-user-answer',
        text: 'Owner answer',
      }),
    ]
    const end = appendLog({
      path,
      after: saved,
      entries,
    })
    const loaded: LogEntry[] = []
    const resumed = readLog({
      path,
      after: saved,
      accept: ({ entry }) => loaded.push(entry),
    })

    expect(loaded).toEqual([
      {
        n: 2,
        v: 1,
        ...entries[0],
      },
      {
        n: 3,
        v: 1,
        ...entries[1],
      },
    ])
    expect(resumed).toEqual(end)
    expect(end).toEqual({
      bytes: statSync(path).size,
      n: 3,
    })
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    ).split('\n')[0]!)).toEqual({
      n: 1,
      v: 1,
      ...first,
    })
    const before = readFileSync(path)
    expect(() => appendLog({
      path,
      after: saved,
      entries: [first],
    })).toThrow(/changed/)
    expect(readFileSync(path)).toEqual(before)
  },
)

test(
  'a torn or invalid final log line is removed before the next durable append',
  () => {
    for (const tail of [
      '{"n":2,"text":"torn',
      '{invalid}\n',
    ]) {
      const path = join(
        folder(),
        'task.log',
      )
      const saved = appendLog({
        path,
        after: EMPTY,
        entries: [
          message({
            id: 'm_first',
            text: 'Saved before the crash',
          }),
        ],
      })
      appendFileSync(
        path,
        tail,
      )
      const loaded: LogEntry[] = []
      const recovered = readLog({
        path,
        accept: ({ entry }) => loaded.push(entry),
      })
      expect(recovered).toEqual(saved)
      expect(statSync(path).size).toBe(saved.bytes)
      expect(loaded.map(entry => entry.id)).toEqual(['m_first'])
      appendLog({
        path,
        after: recovered,
        entries: [
          message({
            id: 'm_after',
            text: 'After recovery',
          }),
        ],
      })
      const ids: string[] = []
      readLog({
        path,
        accept: ({ entry }) => ids.push(entry.id),
      })
      expect(ids).toEqual([
        'm_first',
        'm_after',
      ])
    }
  },
)

test(
  'corruption before the last line reports its file and byte without damaging another task',
  () => {
    const dir = folder()
    const path = join(
      dir,
      'broken-task.log',
    )
    const saved = appendLog({
      path,
      after: EMPTY,
      entries: [
        message({
          id: 'm_saved',
          text: 'Saved',
        }),
      ],
    })
    appendFileSync(
      path,
      '{invalid}\n',
    )
    appendFileSync(
      path,
      `${JSON.stringify({
        n: 3,
        ...message({
          id: 'm_later',
          text: 'Later',
        }),
      })}\n`,
    )
    const before = readFileSync(path)
    expect(() => readLog({
      path,
      accept: () => undefined,
    })).toThrow(`${path} is corrupt at byte ${saved.bytes}`)
    expect(readFileSync(path)).toEqual(before)
    const healthy = join(
      dir,
      'healthy-task.log',
    )
    const end = appendLog({
      path: healthy,
      after: EMPTY,
      entries: [
        message({
          id: 'm_healthy',
          text: 'Healthy',
        }),
      ],
    })
    expect(readLog({
      path: healthy,
      accept: () => undefined,
    })).toEqual(end)
  },
)

test(
  'invalid log positions and numbered records are refused without truncating saved words',
  () => {
    const path = join(
      folder(),
      'task.log',
    )
    const end = appendLog({
      path,
      after: EMPTY,
      entries: [
        message({
          id: 'm_saved',
          text: 'Saved',
        }),
      ],
    })
    const before = readFileSync(path)

    for (const after of [
      {
        bytes: end.bytes + 1,
        n: 1,
      },
      {
        bytes: end.bytes - 1,
        n: 1,
      },
    ]) {
      expect(() => readLog({
        path,
        after,
        accept: () => undefined,
      })).toThrow(/position/)
      expect(readFileSync(path)).toEqual(before)
    }

    appendFileSync(
      path,
      `${JSON.stringify({
        n: 3,
        ...message({
          id: 'm_gap',
          text: 'No second line',
        }),
      })}\n`,
    )
    const numbered = readFileSync(path)
    expect(() => readLog({
      path,
      accept: () => undefined,
    })).toThrow(/corrupt/)
    expect(readFileSync(path)).toEqual(numbered)
  },
)

test(
  'snapshots preserve native identities and log positions, and an unfinished replacement never wins',
  () => {
    const dir = folder()
    const snapshot = {
      v: 1 as const,
      at: AT,
      titan: {
        bytes: 100,
        n: 1,
      },
      tasks: {
        task: {
          task: {
            bytes: 200,
            n: 2,
          },
          worker: 30,
        },
      },
      state: {
        messages: [
          {
            id: 'm_native-input',
            text: 'Saved owner words',
          },
        ],
      },
    }
    expect(readSnapshot({ dir })).toBeUndefined()
    writeSnapshot({
      dir,
      snapshot,
    })
    expect(readSnapshot({ dir })).toEqual(snapshot)
    const staged = join(
      dir,
      'snapshot.json.next',
    )
    writeFileSync(
      staged,
      '{unfinished',
    )
    expect(readSnapshot({ dir })).toEqual(snapshot)
    rmSync(staged)
    const unrelated = join(
      dir,
      'owner-words.txt',
    )
    writeFileSync(
      unrelated,
      'Owner words',
    )
    symlinkSync(
      unrelated,
      staged,
    )
    writeSnapshot({
      dir,
      snapshot,
    })
    expect(readFileSync(
      unrelated,
      'utf8',
    )).toBe('Owner words')
    writeFileSync(
      join(
        dir,
        'snapshot.json',
      ),
      '{invalid',
    )
    expect(readSnapshot({ dir })).toBeUndefined()
    const path = join(
      dir,
      'snapshot.json',
    )
    rmSync(path)
    mkdirSync(path)
    expect(readSnapshot({ dir })).toBeUndefined()
  },
)

test(
  'canonical logs refuse symlinks and directories',
  () => {
    const dir = folder()
    const protectedPath = join(
      dir,
      'owner-words.txt',
    )
    const path = join(
      dir,
      'task.log',
    )
    const words = 'Owner words must survive'
    writeFileSync(
      protectedPath,
      words,
    )
    symlinkSync(
      protectedPath,
      path,
    )
    expect(() => readLog({
      path,
      accept: () => undefined,
    })).toThrow()
    expect(() => appendLog({
      path,
      after: {
        bytes: Buffer.byteLength(words),
        n: 1,
      },
      entries: [
        message({
          id: 'm_new',
          text: 'New words',
        }),
      ],
    })).toThrow()
    expect(readFileSync(
      protectedPath,
      'utf8',
    )).toBe(words)
    rmSync(path)
    mkdirSync(path)
    expect(() => appendLog({
      path,
      after: EMPTY,
      entries: [
        message({
          id: 'm_new',
          text: 'New words',
        }),
      ],
    })).toThrow(/corrupt at byte 0/)
  },
)

test(
  'recovery exposes no owner words until a complete log tail is synced',
  () => {
    const path = join(
      folder(),
      'task.log',
    )
    const end = appendLog({
      path,
      after: EMPTY,
      entries: [
        message({
          id: 'm_saved',
          text: 'Owner words',
        }),
      ],
    })
    const accepted = vi.fn()
    vi.mocked(fdatasyncSync).mockImplementationOnce(() => {
      throw new Error('disk sync failed')
    })
    expect(() => readLog({
      path,
      accept: accepted,
    })).toThrow('disk sync failed')
    expect(accepted).not.toHaveBeenCalled()
    expect(readLog({
      path,
      accept: accepted,
    })).toEqual(end)
    expect(accepted).toHaveBeenCalledWith({
      entry: expect.objectContaining({
        id: 'm_saved',
        text: 'Owner words',
      }),
    })
  },
)

test(
  'registry decisions run in order while synchronous reads remain immediate',
  async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let firstSettled = false
    const first = withAsyncRegistryLock({
      fn: async () => {
        entered.resolve()
        await release.promise

        return withRegistryLock({
          fn: () => {
            firstSettled = true

            return 'first'
          },
        })
      },
    })
    await entered.promise
    const decisions: Promise<string>[] = [first]

    try {
      expect(withRegistryLock({ fn: () => 'unrelated' })).toBe('unrelated')
      const second = withAsyncRegistryLock({
        timeout: 0,
        fn: () => {
          expect(firstSettled).toBe(true)

          return 'second'
        },
      })
      decisions.push(second)
      release.resolve()
      expect(await Promise.all(decisions)).toEqual([
        'first',
        'second',
      ])
    } finally {
      release.resolve()
      await Promise.allSettled(decisions)
    }

    await expect(withAsyncRegistryLock({
      fn: async () => {
        throw new Error('Rejected decision')
      },
    })).rejects.toThrow('Rejected decision')
    expect(await withAsyncRegistryLock({fn: () => 'after refusal'})).toBe('after refusal')
  },
)

test(
  'an unawaited nested decision keeps ownership until its admitted work settles',
  async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const decisions: Promise<unknown>[] = []
    let outerSettled = false
    const outer = withAsyncRegistryLock({
      fn: () => {
        decisions.push(withAsyncRegistryLock({
          fn: async () => {
            entered.resolve()
            await release.promise

            return await withAsyncRegistryLock({
              fn: () => withRegistryLock({ fn: () => 'nested' }),
            })
          },
        }))

        return 'outer'
      },
    })
    decisions.push(outer.then(value => {
      outerSettled = true

      return value
    }))

    try {
      await entered.promise
      await immediate()
      expect(outerSettled).toBe(false)
      expect(withRegistryLock({ fn: () => 'unrelated' })).toBe('unrelated')
      decisions.push(withAsyncRegistryLock({
        timeout: 0,
        fn: () => 'after nested',
      }))
      release.resolve()
      expect(await Promise.all(decisions)).toEqual([
        'outer',
        'nested',
        'after nested',
      ])
    } finally {
      release.resolve()
      await Promise.allSettled(decisions)
    }
  },
)

test.each([
  {
    platform: 'win32',
    failure: 'directory',
    succeeds: true,
  },
  {
    platform: 'darwin',
    failure: 'directory',
    succeeds: false,
  },
  {
    platform: 'win32',
    failure: 'file',
    succeeds: false,
  },
])(
  'atomic records preserve supported sync guarantees on $platform ($failure failure)',
  async ({
    platform,
    failure,
    succeeds,
  }) => {
    const filesystem = await vi.importActual<typeof import('node:fs')>('node:fs')
    const dir = folder()
    const path = join(
      dir,
      'version.json',
    )
    writeFileSync(
      path,
      'old record',
    )
    const originalPlatform = process.platform
    const sync = vi.mocked(fsyncSync)
    let fileSyncs = 0

    // eslint-disable-next-line othrys/object-params -- Node owns this file descriptor signature.
    const syncFile: typeof filesystem.fsyncSync = fd => {
      const target = filesystem.fstatSync(fd).isDirectory() ? 'directory' : 'file'

      if (target === 'file') {
        fileSyncs++
      }

      if (target === failure) {
        throw Object.assign(
          new Error('sync refused'),
          { code: target === 'directory' ? 'EPERM' : 'EIO' },
        )
      }

      filesystem.fsyncSync(fd)
    }

    sync.mockImplementation(syncFile)

    try {
      Object.defineProperty(
        process,
        'platform',
        { value: platform },
      )
      const write = () => replaceFile({
        path,
        text: 'new record',
      })

      if (succeeds) {
        expect(write).not.toThrow()
      } else {
        expect(write).toThrow('sync refused')
      }

      expect(fileSyncs).toBe(1)
      const expectedRecord = failure === 'file' ? 'old record' : 'new record'
      expect(readFileSync(
        path,
        'utf8',
      )).toBe(expectedRecord)
    } finally {
      Object.defineProperty(
        process,
        'platform',
        { value: originalPlatform },
      )
      sync.mockImplementation(filesystem.fsyncSync)
      rmSync(
        dir,
        {
          recursive: true,
          force: true,
        },
      )
    }
  },
)

test(
  'the spool lists its events oldest first, ignores hidden files, clears abandoned temporary files, reads as empty when missing and fails when a file stands in its place',
  ({ onTestFinished }) => {
    const dir = folder()
    onTestFinished(() => rmSync(
      dir,
      { recursive: true },
    ))
    expect(spoolFiles({ dir })).toEqual([])
    expect(removeAbandonedSpoolFiles({ dir })).toBe(0)

    const spool = spoolDir({ dir })
    mkdirSync(spool)
    const now = Date.parse(AT)
    const minute = 60_000
    const clock = vi.spyOn(
      Date,
      'now',
    ).mockReturnValue(now)
    onTestFinished(() => {
      clock.mockRestore()
    })

    const ages = {
      'b.json': 2000,
      'a.json': 1000,
      '.hidden.json': 0,
      'invalid.json.rejected': minute + 1000,
      '.tmp-old': minute + 1000,
      '.tmp-cutoff': minute,
      '.tmp-new': 0,
    }

    for (const [
      name,
      age,
    ] of Object.entries(ages)) {
      const file = join(
        spool,
        name,
      )
      const at = new Date(now - age)
      writeFileSync(
        file,
        '{}',
      )
      utimesSync(
        file,
        at,
        at,
      )
    }

    const names = spoolNames({ dir })

    expect(removeAbandonedSpoolFiles({
      dir,
      names,
    })).toBe(1)
    expect(existsSync(join(
      spool,
      '.tmp-old',
    ))).toBe(false)
    expect(existsSync(join(
      spool,
      '.tmp-new',
    ))).toBe(true)
    expect(existsSync(join(
      spool,
      'invalid.json.rejected',
    ))).toBe(true)
    expect(spoolFiles({
      dir,
      names,
    }).map(file => basename(file))).toEqual([
      'b.json',
      'a.json',
    ])

    rmSync(
      spool,
      { recursive: true },
    )
    writeFileSync(
      spool,
      '',
    )
    expect(() => spoolFiles({ dir })).toThrow()
  },
)
