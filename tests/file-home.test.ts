import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { appendLog, type LogFact } from '#store/log.ts'
import { createTitanFiles, createTaskFiles, moveTaskFiles, readHomeFiles, readTitanFiles, taskFiles } from '#store/file-home.ts'
import { relocateTaskFolder } from '#store/task-index.ts'
import { writeSnapshot } from '#store/snapshot.ts'

const AT = '2026-11-21T03:00:00.000Z'
const homeFolder = () => mkdtempSync(join(
  tmpdir(),
  'othrys-home-files-',
))
const created = ({ id }: { id: string }): LogFact => ({
  at: AT,
  by: 'owner',
  t: 'created',
  id,
  title: id,
  project: 'project',
  kind: 'task',
  ask: 'Owner words',
})
const configured = (): LogFact => ({
  at: AT,
  by: 'owner',
  t: 'config',
  id: 'titan-config',
  name: 'Titan',
})

test(
  'task directory membership overrides old snapshots and new tasks are read from their first native line',
  () => {
    const home = homeFolder()
    const titan = createTitanFiles({
      home,
      titan: 'a',
      entries: [configured()],
    })
    const task = createTaskFiles({
      home,
      titan: 'a',
      task: 'first',
      entries: [created({ id: 'native-first' })],
    })
    writeSnapshot({
      dir: join(
        home,
        'titans',
        'a',
      ),
      snapshot: {
        v: 1,
        at: AT,
        titan,
        tasks: {
          first: {
            task,
            worker: 0,
          },
          removed: {
            task,
            worker: 0,
          },
        },
        state: {
          tasks: [
            'first',
            'removed',
          ],
        },
      },
    })
    createTaskFiles({
      home,
      titan: 'a',
      task: 'second',
      entries: [created({ id: 'native-second' })],
    })
    appendLog({
      path: join(
        taskFiles({
          home,
          titan: 'a',
          task: 'first',
        }),
        'task.log',
      ),
      after: task,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'say',
          id: 'm_native-input',
          text: 'New words',
        },
      ],
    })
    const files = readTitanFiles({
      home,
      titan: 'a',
    })
    expect(Object.keys(files.tasks).sort()).toEqual([
      'first',
      'second',
    ])
    expect(files.tasks.first?.entries.map(entry => entry.id)).toEqual(['m_native-input'])
    expect(files.tasks.second?.entries.map(entry => entry.id)).toEqual(['native-second'])
    expect(files.tasks.second?.fromStart).toBe(true)
  },
)

test(
  'a task move hands the task to another Titan without moving its folder, keeps its copy reference, and resumes a crash before the hand-over once',
  () => {
    for (const interrupted of [
      false,
      true,
    ]) {
      const home = homeFolder()
      createTitanFiles({
        home,
        titan: 'a',
        entries: [configured()],
      })
      createTitanFiles({
        home,
        titan: 'b',
        entries: [configured()],
      })
      const copy = join(
        home,
        'copies',
        'project-1',
      )
      mkdirSync(
        copy,
        { recursive: true },
      )
      writeFileSync(
        join(
          copy,
          'proof.txt',
        ),
        'The copy stays here',
      )
      const after = createTaskFiles({
        home,
        titan: 'a',
        task: 'moving',
        entries: [
          created({ id: 'native-created' }),
          {
            at: AT,
            by: 'daemon',
            t: 'copy',
            id: 'native-copy',
            path: copy,
          },
        ],
      })
      const source = taskFiles({
        home,
        titan: 'a',
        task: 'moving',
      })
      writeFileSync(
        join(
          source,
          'worker.log',
        ),
        'note: still working\n',
      )

      if (interrupted) {
        appendLog({
          path: join(
            source,
            'task.log',
          ),
          after,
          entries: [
            {
              at: AT,
              by: 'owner',
              t: 'moved',
              id: 'native-move',
              from: 'a',
              to: 'b',
            },
          ],
        })
      } else {
        moveTaskFiles({
          home,
          from: 'a',
          to: 'b',
          task: 'moving',
          after,
          fact: {
            at: AT,
            by: 'owner',
            t: 'moved',
            id: 'native-move',
            from: 'a',
            to: 'b',
          },
        })
        expect(readFileSync(
          join(
            source,
            'owner',
          ),
          'utf8',
        )).toBe('b\n')
      }

      expect(readTitanFiles({
        home,
        titan: 'a',
      }).tasks).toEqual({})
      const destination = readTitanFiles({
        home,
        titan: 'b',
      }).tasks.moving!
      expect(destination.entries.map(entry => entry.id)).toEqual([
        'native-created',
        'native-copy',
        'native-move',
      ])
      expect(destination.entries[1]?.path).toBe(copy)
      expect(readFileSync(
        join(
          copy,
          'proof.txt',
        ),
        'utf8',
      )).toBe('The copy stays here')
      expect(readFileSync(
        join(
          taskFiles({
            home,
            titan: 'b',
            task: 'moving',
          }),
          'worker.log',
        ),
        'utf8',
      )).toBe('note: still working\n')
      expect(existsSync(source)).toBe(true)
      expect(readTitanFiles({
        home,
        titan: 'b',
      }).tasks.moving?.position.n).toBe(3)
    }
  },
)

test(
  'one corrupt task is quarantined while healthy task logs remain readable',
  () => {
    const home = homeFolder()
    createTitanFiles({
      home,
      titan: 'a',
      entries: [configured()],
    })
    createTaskFiles({
      home,
      titan: 'a',
      task: 'broken',
      entries: [created({ id: 'broken-first' })],
    })
    createTaskFiles({
      home,
      titan: 'a',
      task: 'healthy',
      entries: [created({ id: 'healthy-first' })],
    })
    const path = join(
      taskFiles({
        home,
        titan: 'a',
        task: 'broken',
      }),
      'task.log',
    )
    appendFileSync(
      path,
      '{bad}\n',
    )
    appendFileSync(
      path,
      `${JSON.stringify({
        n: 3,
        ...created({ id: 'later' }),
      })}\n`,
    )
    const before = readFileSync(path)
    const files = readTitanFiles({
      home,
      titan: 'a',
    })
    expect(files.tasks.broken?.issue?.code).toBe('LOG_CORRUPT')
    expect(files.tasks.broken?.entries).toEqual([])
    expect(files.tasks.healthy?.entries[0]?.id).toBe('healthy-first')
    expect(readFileSync(path)).toEqual(before)
  },
)

test(
  'home recovery reloads a destination that was read before the interrupted move',
  () => {
    const home = homeFolder()
    createTitanFiles({
      home,
      titan: 'a',
      entries: [configured()],
    })
    createTitanFiles({
      home,
      titan: 'z',
      entries: [configured()],
    })
    const after = createTaskFiles({
      home,
      titan: 'z',
      task: 'moving',
      entries: [created({ id: 'native-created' })],
    })
    appendLog({
      path: join(
        taskFiles({
          home,
          titan: 'z',
          task: 'moving',
        }),
        'task.log',
      ),
      after,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'moved',
          id: 'native-move',
          from: 'z',
          to: 'a',
        },
      ],
    })
    const loaded = readHomeFiles({ home })
    expect(loaded.get('z')?.tasks).toEqual({})
    expect(loaded.get('a')?.tasks.moving?.entries.map(entry => entry.id)).toEqual([
      'native-created',
      'native-move',
    ])
  },
)

test(
  'a move to a Titan without a native log is refused before the task log changes',
  () => {
    const home = homeFolder()
    createTitanFiles({
      home,
      titan: 'a',
      entries: [configured()],
    })
    mkdirSync(
      join(
        home,
        'titans',
        'b',
      ),
      { recursive: true },
    )
    const after = createTaskFiles({
      home,
      titan: 'a',
      task: 'same',
      entries: [created({ id: 'source-created' })],
    })
    const log = join(
      taskFiles({
        home,
        titan: 'a',
        task: 'same',
      }),
      'task.log',
    )
    const original = readFileSync(log)
    expect(() => moveTaskFiles({
      home,
      from: 'a',
      to: 'b',
      task: 'same',
      after,
      fact: {
        at: AT,
        by: 'owner',
        t: 'moved',
        id: 'native-move',
        from: 'a',
        to: 'b',
      },
    })).toThrow(/no regular native log/)
    expect(readFileSync(log)).toEqual(original)
  },
)

test(
  'old homes are left untouched and a missing created fact quarantines only its task',
  () => {
    const home = homeFolder()
    const legacy = join(
      home,
      'titans',
      'legacy',
    )
    mkdirSync(
      legacy,
      { recursive: true },
    )
    const old = join(
      legacy,
      'events.jsonl',
    )
    writeFileSync(
      old,
      'Old data is not imported or rewritten\n',
    )
    createTitanFiles({
      home,
      titan: 'a',
      entries: [configured()],
    })
    const after = createTaskFiles({
      home,
      titan: 'a',
      task: 'healthy',
      entries: [created({ id: 'native-created' })],
    })
    expect(() => moveTaskFiles({
      home,
      from: 'a',
      to: 'legacy',
      task: 'healthy',
      after,
      fact: {
        at: AT,
        by: 'owner',
        t: 'moved',
        id: 'move-to-legacy',
        from: 'a',
        to: 'legacy',
      },
    })).toThrow(/no regular native log/)
    expect(existsSync(join(
      legacy,
      'ideas',
    ))).toBe(false)
    mkdirSync(
      taskFiles({
        home,
        titan: 'a',
        task: 'empty',
      }),
      { recursive: true },
    )
    const loaded = readHomeFiles({ home })
    expect([...loaded.keys()]).toEqual(['a'])
    expect(loaded.get('a')?.tasks.empty?.issue?.code).toBe('LOG_CORRUPT')
    expect(loaded.get('a')?.tasks.healthy?.entries[0]?.id).toBe('native-created')
    expect(readFileSync(
      old,
      'utf8',
    )).toBe('Old data is not imported or rewritten\n')

    expect(readHomeFiles({ home }).get('a')?.tasks.healthy?.position).toEqual(after)
  },
)

const seed = ({
  home,
  dir,
  id,
  titan,
}: {
  home: string
  dir: string[]
  id: string
  titan?: string
}) => {
  const folder = join(
    home,
    ...dir,
    id,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  writeFileSync(
    join(
      folder,
      'task.log',
    ),
    `${JSON.stringify({
      n: 1,
      ...created({ id }),
      ...titan ? { event: { titanId: titan } } : {},
    })}\n`,
  )
}

const twoTitans = () => {
  const home = homeFolder()

  for (const titan of [
    'a',
    'b',
  ]) {
    createTitanFiles({
      home,
      titan,
      entries: [configured()],
    })
  }

  return home
}

test(
  'a new task lands under its project or in the Ideas column folder, and is found by id from either',
  () => {
    const home = twoTitans()
    createTaskFiles({
      home,
      titan: 'a',
      task: 'in-project',
      entries: [created({ id: 'in-project' })],
    })
    const noProject: LogFact = created({ id: 'an-idea' })
    delete noProject.project
    expect(() => createTaskFiles({
      home,
      titan: 'b',
      task: 'in-project',
      entries: [noProject],
    })).toThrow(/already exists/)
    createTaskFiles({
      home,
      titan: 'a',
      task: 'an-idea',
      entries: [noProject],
    })
    const where = ({ task }: { task: string }) => taskFiles({
      home,
      titan: 'a',
      task,
    })

    expect(where({ task: 'in-project' })).toBe(join(
      home,
      'projects',
      'project',
      'tasks',
      'in-project',
    ))
    expect(where({ task: 'an-idea' })).toBe(join(
      home,
      'projects',
      'ideas',
      'tasks',
      'an-idea',
    ))
    expect(Object.keys(readHomeFiles({ home }).get('a')?.tasks ?? {}).sort()).toEqual([
      'an-idea',
      'in-project',
    ])
  },
)

test(
  'a move from the wrong Titan leaves the actual owner and task log intact',
  () => {
    const home = twoTitans()
    const task = 'owned-by-a'
    const after = createTaskFiles({
      home,
      titan: 'a',
      task,
      entries: [created({ id: task })],
    })
    const dir = taskFiles({
      home,
      titan: 'a',
      task,
    })
    const log = join(
      dir,
      'task.log',
    )
    const before = readFileSync(log)

    expect(() => moveTaskFiles({
      home,
      from: 'b',
      to: 'a',
      task,
      after,
      fact: {
        at: AT,
        by: 'owner',
        t: 'moved',
        id: 'wrong-source',
        from: 'b',
        to: 'a',
      },
    })).toThrow(/does not own/)
    expect(readFileSync(log)).toEqual(before)
    expect(readFileSync(
      join(
        dir,
        'owner',
      ),
      'utf8',
    )).toBe('a\n')
  },
)

test(
  'the first worker report written through an old path survives a return to the original project',
  () => {
    const home = twoTitans()
    const task = 'first-report'
    createTaskFiles({
      home,
      titan: 'a',
      task,
      entries: [created({ id: task })],
    })
    const report = join(
      home,
      'projects/project/tasks',
      task,
      'worker.log',
    )
    relocateTaskFolder({
      home,
      task,
    })
    appendFileSync(
      report,
      'note: first report\n',
    )
    expect(readFileSync(
      join(
        home,
        'projects/ideas/tasks',
        task,
        'worker.log',
      ),
      'utf8',
    )).toBe('note: first report\n')
    relocateTaskFolder({
      home,
      task,
      project: 'project',
    })
    expect(readFileSync(
      report,
      'utf8',
    )).toBe('note: first report\n')
  },
)

test(
  'a link to another task cannot supply the owner file',
  () => {
    const home = twoTitans()
    const parent = join(
      home,
      'projects/project/tasks',
    )

    for (const task of [
      'first',
      'second',
    ]) {
      seed({
        home,
        dir: ['projects/project/tasks'],
        id: task,
        titan: 'a',
      })
    }

    writeFileSync(
      join(
        parent,
        'first/owner',
      ),
      'b\n',
    )
    symlinkSync(
      '../first/owner',
      join(
        parent,
        'second/owner',
      ),
    )
    expect(() => readHomeFiles({ home })).toThrow(/Invalid task owner/)
  },
)

test(
  'tasks under a project belong to the Titan their owner file or created fact names',
  () => {
    const home = twoTitans()
    seed({
      home,
      dir: [
        'projects',
        'off-finance',
        'tasks',
      ],
      id: 'p-for-b',
      titan: 'b',
    })
    seed({
      home,
      dir: [
        'projects',
        'off-finance',
        'tasks',
      ],
      id: 'p-handed-to-a',
      titan: 'b',
    })
    writeFileSync(
      join(
        home,
        'projects',
        'off-finance',
        'tasks',
        'p-handed-to-a',
        'owner',
      ),
      'a\n',
    )
    const titans = readHomeFiles({ home })

    expect(Object.keys(titans.get('b')?.tasks ?? {})).toEqual(['p-for-b'])
    expect(Object.keys(titans.get('a')?.tasks ?? {})).toEqual(['p-handed-to-a'])
    writeFileSync(
      join(
        home,
        'projects/off-finance/tasks/p-handed-to-a/owner',
      ),
      'invalid owner!\n',
    )
    expect(() => readHomeFiles({ home })).toThrow(/Invalid task owner/)
  },
)

test(
  'a project task that names no Titan is left out, and an ideas folder with an unreadable log is reported on its Titan',
  () => {
    const home = twoTitans()
    seed({
      home,
      dir: [
        'projects',
        'off-finance',
        'tasks',
      ],
      id: 'nobody',
    })
    mkdirSync(
      join(
        home,
        'titans',
        'a',
        'ideas',
        'unreadable',
        'task.log',
      ),
      { recursive: true },
    )
    const titans = readHomeFiles({ home })

    expect(Object.keys(titans.get('b')?.tasks ?? {})).toEqual([])
    expect(Object.keys(titans.get('a')?.tasks ?? {})).toEqual(['unreadable'])
    expect(titans.get('a')?.tasks.unreadable?.issue).toBeDefined()
    expect(() => createTaskFiles({
      home,
      titan: 'b',
      task: 'nobody',
      entries: [created({ id: 'nobody' })],
    })).toThrow(/already exists/)
    expect(readHomeFiles({ home }).get('b')?.tasks.nobody).toBeUndefined()
  },
)

test(
  'the same task id in two folders stops the read even when the first has no owner',
  () => {
    const home = twoTitans()
    seed({
      home,
      dir: [
        'projects',
        'off-finance',
        'tasks',
      ],
      id: 'twice',
      titan: 'a',
    })
    seed({
      home,
      dir: [
        'titans',
        'a',
        'ideas',
      ],
      id: 'twice',
      titan: 'a',
    })

    expect(() => readHomeFiles({ home })).toThrow('task id in two folders: twice')
    writeFileSync(
      join(
        home,
        'projects/off-finance/tasks/twice/moved',
      ),
      'stale marker\n',
    )
    expect(() => readHomeFiles({ home })).toThrow('task id in two folders: twice')
    seed({
      home,
      dir: [
        'projects',
        'off-finance',
        'tasks',
      ],
      id: 'twice',
    })
    expect(() => readHomeFiles({ home })).toThrow('task id in two folders: twice')
  },
)

test(
  'a Titan can be created over a folder that holds only its memory file, and keeps that file',
  () => {
    const home = homeFolder()
    mkdirSync(
      join(
        home,
        'titans',
        'a',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        home,
        'titans',
        'a',
        'memory.md',
      ),
      'notes\n',
    )
    const folder = join(
      home,
      'titans',
      'a',
    )
    const otherNotes = join(
      home,
      'titans',
      '.a-memory.md',
    )
    writeFileSync(
      otherNotes,
      'unrelated notes\n',
    )
    const before = readFileSync(join(
      folder,
      'memory.md',
    ))
    expect(() => createTitanFiles({
      home,
      titan: 'a',
      entries: [created({ id: 'invalid-first-fact' })],
    })).toThrow()
    expect(readFileSync(join(
      folder,
      'memory.md',
    ))).toEqual(before)
    createTitanFiles({
      home,
      titan: 'a',
      entries: [configured()],
    })

    expect(readFileSync(
      join(
        home,
        'titans',
        'a',
        'memory.md',
      ),
      'utf8',
    )).toBe('notes\n')
    expect(readFileSync(
      otherNotes,
      'utf8',
    )).toBe('unrelated notes\n')
    expect(existsSync(join(
      home,
      'titans',
      'a',
      'titan.log',
    ))).toBe(true)
  },
)
