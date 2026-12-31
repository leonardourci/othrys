// Runs for: apps/server/tasks
// Holds: which packages and builds leave a finished task's folder and what stays, that a task marked as left out keeps its packages and drawing versions, that open and reopened tasks and those with a running program or an open file are left alone, that a cleaned task is cleaned again only after it is finished again, or once when the cleanup learned to remove more, and that packages which change between the two checks, or are aside when the server is killed, are put back.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { readSettings } from '#settings/store.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { WAIT_MS } from '../setup/until.ts'
import { git } from '../setup/upgrade.ts'

const HOLD_POLLS = WAIT_MS / 50
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const cleanAfter = async ({ hours }: { hours: number }) => {
  editSettings({
    change: ({ document }) => {
      document.global.doneAfterHours = hours
    },
  })
  await until({
    what: `finished tasks to wait ${hours} hours`,
    check: () => readSettings().settings.doneAfterHours === hours,
  })
}

const write = ({
  root,
  files,
}: {
  root: string
  files: string[]
}) => {
  for (const file of files) {
    const path = join(
      root,
      file,
    )
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      `${file}\n`,
    )
  }
}

const saveTask = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
    ],
  })
  const { id } = await titan.task({ key })
  const folder = join(
    process.env.OTHRYS_HOME!,
    'runtime/tasks',
    id,
  )
  write({
    root: folder,
    files: ['node_modules/pkg/index.js'],
  })

  return {
    id: id as string,
    folder,
    packages: join(
      folder,
      'node_modules/pkg/index.js',
    ),
  }
}

const finish = ({
  titan,
  key,
  state = 'done',
}: {
  titan: Titan
  key: string
  state?: 'done' | 'cancelled'
}) => titan.owner({
  args: [
    'outcome',
    key,
    state,
  ],
})

const reopen = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => titan.owner({
  args: [
    'outcome',
    key,
    '--clear',
  ],
})

const loggedLines = async () => {
  await flushLogs()

  return logFiles().flatMap(({ path }) => readFileSync(
    path,
    'utf8',
  ).split('\n'))
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

const cleanupLines = async ({ task }: { task: string }) =>
  (await loggedLines()).filter(line => line.operation === 'task.cleanup' && line.taskId === task)

const cleanupLine = ({ task }: { task: string }) => until({
  what: `the cleanup of ${task}`,
  check: async () => (await cleanupLines({ task })).at(-1),
})

test(
  'a finished task loses its packages, builds and what a cut-off cleanup left, and keeps its work, results and linked files',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'finished',
    })
    const app = join(
      task.folder,
      'app',
    )
    const outside = titan.folder({ name: 'outside' })
    write({
      root: outside,
      files: ['node_modules/pkg/index.js'],
    })
    write({
      root: app,
      files: [
        'README.md',
        'tools/build/run.sh',
      ],
    })
    writeFileSync(
      join(
        app,
        '.gitignore',
      ),
      'node_modules\ndist\nbuild\ncoverage\n.cache\n',
    )

    for (const args of [
      [
        'init',
        '-q',
      ],
      [
        'add',
        '--force',
        '.',
      ],
      [
        'commit',
        '-q',
        '-m',
        'init',
      ],
    ]) {
      git({
        cwd: app,
        args,
      })
    }

    writeFileSync(
      join(
        app,
        'README.md',
      ),
      'stashed work\n',
    )
    git({
      cwd: app,
      args: [
        'stash',
        'push',
        '-q',
      ],
    })

    for (const worktree of [
      '../tree',
      'build/inner',
    ]) {
      git({
        cwd: app,
        args: [
          'worktree',
          'add',
          '-q',
          '--detach',
          worktree,
        ],
      })
    }

    const removed = [
      'node_modules/pkg/index.js',
      'app/node_modules/pkg/dist/index.js',
      'app/dist/index.js',
      'app/web/node_modules/pkg/index.js',
      'app/linked/node_modules/pkg/index.js',
      'tree/node_modules/pkg/index.js',
    ]
    const cutOff = 'node_modules.0b1f3c1e-5f0e-4c59-9d5b-0a8f5f4c2f11.removing/pkg/index.js'
    const kept = [
      'app/tools/build/run.sh',
      'app/target/new-work.rs',
      'app/.cache/run.log',
      'app/coverage/Screenshot-1.png',
      'app/web/dist/report.html',
      'app/linked/dist/index.html',
      'notes/build/plan.md',
      'outside/node_modules/pkg/index.js',
    ]
    write({
      root: task.folder,
      files: [
        cutOff,
        ...removed,
        'app/target/new-work.rs',
        'app/.cache/run.log',
        'app/coverage/Screenshot-1.png',
        'app/web/dist/report.html',
        'app/linked/dist/index.html',
        'notes/build/plan.md',
      ],
    })
    symlinkSync(
      outside,
      join(
        task.folder,
        'outside',
      ),
      'dir',
    )
    write({
      root: process.env.OTHRYS_HOME!,
      files: ['documents/linked-report.md'],
    })
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'documents/linked-report.md',
      ),
      `[Report](${task.folder}/app/web/dist/report.html)\n[App](${task.folder}/app/linked/)\n`,
    )

    await finish({
      titan,
      key: 'finished',
    })
    const line = await cleanupLine({ task: task.id })

    const present = [
      cutOff,
      ...removed,
      ...kept,
    ].filter(file => existsSync(join(
      task.folder,
      file,
    )))
    expect(present).toEqual(kept)
    expect(git({
      cwd: app,
      args: [
        'show',
        `refs/othrys/discarded/${task.id}:README.md`,
      ],
    })).toBe('README.md')
    expect(git({
      cwd: app,
      args: [
        'stash',
        'show',
        '-p',
      ],
    })).toContain('+stashed work')
    expect(line.count).toBe(14)
    expect(line.bytes).toBeGreaterThan(0)
  },
)

test(
  'open and reopened tasks keep their packages while a cancelled one loses them once its time in Done is up',
  async () => {
    await cleanAfter({ hours: 1 })
    const titan = await othrys.titan()
    const open = await saveTask({
      titan,
      key: 'open',
    })
    const reopened = await saveTask({
      titan,
      key: 'reopened',
    })
    const cancelled = await saveTask({
      titan,
      key: 'cancelled',
    })
    await finish({
      titan,
      key: 'reopened',
    })
    await reopen({
      titan,
      key: 'reopened',
    })
    await finish({
      titan,
      key: 'cancelled',
      state: 'cancelled',
    })
    expect(await cleanupLines({ task: cancelled.id })).toEqual([])
    expect(existsSync(cancelled.packages)).toBe(true)

    await cleanAfter({ hours: 0 })
    await saveTask({
      titan,
      key: 'later',
    })
    await cleanupLine({ task: cancelled.id })
    expect(existsSync(cancelled.packages)).toBe(false)
    expect(existsSync(open.packages)).toBe(true)
    expect(existsSync(reopened.packages)).toBe(true)
  },
)

test(
  'reopening a task while its cleanup runs keeps the packages it had not removed yet',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'reopened-midway',
    })
    const bin = titan.folder({ name: 'held-bin' })
    const held = join(
      bin,
      'held',
    )
    const release = join(
      bin,
      'release',
    )
    writeFileSync(
      join(
        bin,
        'du',
      ),
      `#!/bin/sh
case "$*" in *${task.id}*) ;; *) exec /usr/bin/du "$@";; esac
touch '${held}'
polls=0
while [ ! -f '${release}' ] && [ $polls -lt ${HOLD_POLLS} ]; do sleep 0.05; polls=$((polls + 1)); done
exec /usr/bin/du "$@"
`,
      { mode: 0o755 },
    )
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    onTestFinished(() => {
      process.env.PATH = path
    })
    await finish({
      titan,
      key: 'reopened-midway',
    })
    await until({
      what: 'the cleanup to reach the packages',
      check: () => existsSync(held),
    })
    await reopen({
      titan,
      key: 'reopened-midway',
    })
    writeFileSync(
      release,
      '',
    )
    const line = await cleanupLine({ task: task.id })
    expect(line.status).toBe('skipped: the task is active again')
    expect(existsSync(task.packages)).toBe(true)
  },
)

test(
  'a finished task whose folder a running process uses is skipped with the reason',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'busy',
    })
    const cutOff = 'node_modules.0b1f3c1e-5f0e-4c59-9d5b-0a8f5f4c2f11.removing/pkg/index.js'
    write({
      root: task.folder,
      files: [cutOff],
    })
    const child = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.resume(); process.stdout.write('ready')",
      ],
      { cwd: task.folder },
    )
    const closed = once(
      child,
      'close',
    )
    onTestFinished(async () => {
      child.stdin.end()
      await closed
    })
    await once(
      child.stdout,
      'data',
    )
    await finish({
      titan,
      key: 'busy',
    })
    const line = await cleanupLine({ task: task.id })
    expect(line.status).toBe('skipped: a running process uses its folder')
    expect(existsSync(task.packages)).toBe(true)
    expect(existsSync(join(
      task.folder,
      cutOff,
    ))).toBe(true)
  },
)

const inPlaceOf = ({
  titan,
  command,
  script,
}: {
  titan: Titan
  command: 'du' | 'find' | 'grep'
  script: string
}) => {
  const bin = titan.folder({ name: `${command}-bin` })
  writeFileSync(
    join(
      bin,
      command,
    ),
    `#!/bin/sh\n${script}\nexec /usr/bin/${command} "$@"\n`,
    { mode: 0o755 },
  )

  return `${bin}:${process.env.PATH}`
}

test(
  'packages that change between the two checks are put back, with the new file in them',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'changed',
    })
    const written = join(
      task.folder,
      'node_modules/pkg/patched.js',
    )
    const path = process.env.PATH
    process.env.PATH = inPlaceOf({
      titan,
      command: 'du',
      script: `echo new > '${written}'`,
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await finish({
      titan,
      key: 'changed',
    })
    const line = await cleanupLine({ task: task.id })
    expect(line.status).toMatch(/^skipped: .*node_modules: it changed while it was checked$/)
    expect(existsSync(written)).toBe(true)
    expect(existsSync(task.packages)).toBe(true)
  },
)

const finishTogether = async ({
  titan,
  keys,
  grep,
}: {
  titan: Titan
  keys: string[]
  grep: string
}) => {
  await cleanAfter({ hours: 1000 })
  const tasks = []

  for (const key of keys) {
    tasks.push(await saveTask({
      titan,
      key,
    }))
    await finish({
      titan,
      key,
    })
  }

  const path = process.env.PATH
  process.env.PATH = inPlaceOf({
    titan,
    command: 'grep',
    script: grep,
  })
  onTestFinished(() => {
    process.env.PATH = path
  })

  return tasks
}

test(
  'tasks cleaned in one pass share one search for links and keep only the package file a document names',
  async () => {
    const titan = await othrys.titan()
    const searches = join(
      titan.folder({ name: 'searches' }),
      'log',
    )
    const tasks = await finishTogether({
      titan,
      keys: [
        'pass-first',
        'pass-second',
        'pass-linked',
      ],
      grep: `echo search >> '${searches}'`,
    })
    const linked = tasks.at(-1)!
    write({
      root: linked.folder,
      files: ['node_modules/pkg/extra.js'],
    })
    write({
      root: process.env.OTHRYS_HOME!,
      files: ['documents/linked-packages.md'],
    })
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'documents/linked-packages.md',
      ),
      `[Package](${linked.packages})\n`,
    )

    await cleanAfter({ hours: 0 })
    await saveTask({
      titan,
      key: 'pass-starts',
    })

    for (const { id } of tasks) {
      await cleanupLine({ task: id })
    }

    expect(tasks.map(({ packages }) => existsSync(packages))).toEqual([
      false,
      false,
      true,
    ])
    expect(existsSync(join(
      linked.folder,
      'node_modules/pkg/extra.js',
    ))).toBe(false)
    expect(readFileSync(
      searches,
      'utf8',
    )).toBe('search\n')
  },
)

test(
  'a search for links that fails skips one task, and the next task of the pass searches again',
  async () => {
    const titan = await othrys.titan()
    const failed = join(
      titan.folder({ name: 'failed-search' }),
      'failed',
    )
    const tasks = await finishTogether({
      titan,
      keys: [
        'search-fails',
        'search-works',
      ],
      grep: `if [ ! -f '${failed}' ]; then touch '${failed}'; exit 2; fi`,
    })
    await cleanAfter({ hours: 0 })
    await saveTask({
      titan,
      key: 'failing-pass-starts',
    })
    const lines = []

    for (const { id } of tasks) {
      lines.push(await cleanupLine({ task: id }))
    }

    expect(lines.map(({ status }) => status).sort()).toEqual([
      'cleaned',
      'skipped: its folder could not be checked or cleaned',
    ])
    expect(tasks.filter(({ packages }) => existsSync(packages))).toHaveLength(1)
  },
)

test(
  'a server killed while packages are aside puts them back at its next start, and a later cleanup removes them',
  async () => {
    await cleanAfter({ hours: 1000 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'killed',
    })
    await finish({
      titan,
      key: 'killed',
    })
    await othrys.stop()
    onTestFinished(() => othrys.restart())
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    const server = spawn(
      process.execPath,
      [
        '--conditions=source',
        join(
          import.meta.dirname,
          '../setup/fixtures/handoff-server.ts',
        ),
      ],
      {
        env: {
          ...process.env,
          OTHRYS_CRASH_TITAN: titan.id,
          PATH: inPlaceOf({
            titan,
            command: 'find',
            script: `case "$1" in '${task.folder}'/*.checking) kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac`,
          }),
        },
        stdio: 'ignore',
      },
    )
    const [
      , signal,
    ] = await once(
      server,
      'exit',
    )
    expect(signal).toBe('SIGKILL')
    const aside = () => readdirSync(task.folder).filter(name => name.startsWith('node_modules.'))
    expect(existsSync(task.packages)).toBe(false)
    expect(aside()).toEqual([expect.stringMatching(/\.checking$/)])

    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 1000
      },
    })
    await othrys.restart({ restored: titan })
    expect(existsSync(task.packages)).toBe(true)
    expect(aside()).toEqual([])

    await cleanAfter({ hours: 0 })
    await saveTask({
      titan,
      key: 'after-crash',
    })
    expect((await cleanupLine({ task: task.id })).status).toMatch(/^cleaned/)
    expect(existsSync(task.packages)).toBe(false)
  },
)

test(
  'a task cleaned before the cleanup learned to remove more is cleaned once more',
  async () => {
    await cleanAfter({ hours: 1000 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'cleaned-before',
    })
    await finish({
      titan,
      key: 'cleaned-before',
    })
    const { doneAt } = (await titan.owner({
      args: [
        'task',
        'show',
        'cleaned-before',
        '--full',
      ],
    })).task
    expect(doneAt).toEqual(expect.any(String))
    writeFileSync(
      join(
        task.folder,
        'cleaned.json',
      ),
      JSON.stringify({ doneAt }),
    )
    await cleanAfter({ hours: 0 })
    await saveTask({
      titan,
      key: 'after-old-mark',
    })
    await cleanupLine({ task: task.id })
    expect(existsSync(task.packages)).toBe(false)
  },
)

test(
  'a closed task that was marked to be left out keeps its packages and every version of its drawings, also after the cleanup learned to remove more',
  async () => {
    await cleanAfter({ hours: 1000 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'left-out',
    })
    const page = join(
      titan.folder({ name: 'left-out-page' }),
      'index.html',
    )

    const show = ({ body }: { body: string }) => {
      writeFileSync(
        page,
        `<!doctype html><title>Page</title>${body}`,
      )

      return titan.owner({
        args: [
          'drawing',
          '--task',
          task.id,
          '--page',
          page,
        ],
      })
    }

    const first = await show({ body: '<h1>First</h1>' })
    await show({ body: '<h1>Second</h1>' })
    await finish({
      titan,
      key: 'left-out',
    })
    const { doneAt } = (await titan.owner({
      args: [
        'task',
        'show',
        'left-out',
        '--full',
      ],
    })).task
    expect(doneAt).toEqual(expect.any(String))
    writeFileSync(
      join(
        task.folder,
        'cleaned.json',
      ),
      JSON.stringify({
        doneAt,
        covers: 2,
        leftOut: true,
      }),
    )
    await cleanAfter({ hours: 0 })
    const beside = await saveTask({
      titan,
      key: 'after-left-out',
    })
    await finish({
      titan,
      key: 'after-left-out',
    })
    await cleanupLine({ task: beside.id })
    expect(existsSync(beside.packages)).toBe(false)
    expect(existsSync(task.packages)).toBe(true)
    expect(await cleanupLines({ task: task.id })).toEqual([])
    expect(await (await fetch(first.address)).text()).toContain('<h1>First</h1>')
  },
)

test(
  'a finished task saves phone release files and removes ordinary build output',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'release',
    })
    const app = join(
      task.folder,
      'app',
    )
    write({
      root: app,
      files: [
        'build/shop.aab',
        'dist/index.js',
      ],
    })
    writeFileSync(
      join(
        app,
        '.gitignore',
      ),
      'build\ndist\n',
    )
    git({
      cwd: app,
      args: [
        'init',
        '-q',
      ],
    })
    await finish({
      titan,
      key: 'release',
    })
    const line = await cleanupLine({ task: task.id })
    expect(existsSync(join(
      app,
      'build/shop.aab',
    ))).toBe(true)
    expect(existsSync(join(
      app,
      'dist/index.js',
    ))).toBe(false)
    expect(line.status).toContain('app: git cannot read its checkout')
    expect(readFileSync(
      join(
        task.folder,
        'from-copy/runtime/app/build/shop.aab',
      ),
      'utf8',
    )).toBe('build/shop.aab\n')
  },
)

test(
  'a finished task waits while a program started elsewhere has a file of its folder open',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'open-file',
    })
    const reader = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.once('data', path => { require('node:fs').openSync(String(path)); process.stdout.write('ready') })",
      ],
      { cwd: titan.folder({ name: 'elsewhere' }) },
    )
    const closed = once(
      reader,
      'close',
    )
    onTestFinished(async () => {
      reader.kill()
      await closed
    })
    reader.stdin.write(task.packages)
    await once(
      reader.stdout,
      'data',
    )
    await finish({
      titan,
      key: 'open-file',
    })
    const line = await cleanupLine({ task: task.id })
    expect(line.status).toBe('skipped: a running process uses its folder')
    expect(existsSync(task.packages)).toBe(true)
  },
)

test(
  'a cleaned task is left alone after a restart and cleaned again once it is finished again',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'cleaned',
    })
    await finish({
      titan,
      key: 'cleaned',
    })
    await cleanupLine({ task: task.id })
    expect(existsSync(task.packages)).toBe(false)

    await othrys.restart({
      restored: titan,
      whileStopped: () => write({
        root: task.folder,
        files: ['node_modules/pkg/index.js'],
      }),
    })
    const next = await saveTask({
      titan,
      key: 'next',
    })
    await finish({
      titan,
      key: 'next',
    })
    await cleanupLine({ task: next.id })
    expect(existsSync(task.packages)).toBe(true)
    expect(await cleanupLines({ task: task.id })).toHaveLength(1)

    await reopen({
      titan,
      key: 'cleaned',
    })
    await finish({
      titan,
      key: 'cleaned',
    })
    await until({
      what: 'the second cleanup',
      check: async () => (await cleanupLines({ task: task.id })).length === 2,
    })
    expect(existsSync(task.packages)).toBe(false)
  },
)

test(
  'a server stop ends a running cleanup at once, leaves its folder whole or gone, and the next start finishes it',
  async () => {
    await cleanAfter({ hours: 0 })
    const titan = await othrys.titan()
    const task = await saveTask({
      titan,
      key: 'cut-off',
    })
    const bin = titan.folder({ name: 'slow-rm' })
    const deleting = join(
      bin,
      'deleting',
    )
    writeFileSync(
      join(
        bin,
        'rm',
      ),
      `#!/bin/sh
for folder; do :; done
/bin/rm -rf "$folder/pkg"
echo $$ > '${deleting}.new'
/bin/mv '${deleting}.new' '${deleting}'
polls=0
while [ $polls -lt ${2 * HOLD_POLLS} ]; do sleep 0.05; polls=$((polls + 1)); done
`,
      { mode: 0o755 },
    )
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    onTestFinished(() => {
      process.env.PATH = path
    })
    await finish({
      titan,
      key: 'cut-off',
    })
    await until({
      what: 'the cleanup to be deleting the packages',
      check: () => existsSync(deleting),
    })
    const pid = Number(readFileSync(
      deleting,
      'utf8',
    ))
    const cutOffFolders = () => readdirSync(task.folder).filter(name => name.endsWith('.removing'))
    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        process.env.PATH = path
        await until({
          what: 'the deletion to end with the server',
          check: () => {
            try {
              process.kill(
                pid,
                0,
              )

              return false
            } catch {
              return true
            }
          },
        })
        const gaveUp = (await loggedLines()).filter(line => line.operation === 'titan.close' && line.titanId === titan.id)
        expect(gaveUp).toEqual([])
        expect(readdirSync(task.folder)).not.toContain('node_modules')
        expect(cutOffFolders()).toHaveLength(1)
      },
    })
    expect((await cleanupLine({ task: task.id })).status).toMatch(/^cleaned/)
    expect(cutOffFolders()).toEqual([])
  },
)
