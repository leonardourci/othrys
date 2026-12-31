// Runs for: apps/server/tasks, apps/server/projects, apps/server/workers
// Holds: what a card's copy loses after a day without work and what stays in it, that a package with a plain folder named objects goes, that the packages of one install stay together when one of them holds a repository, that every version of the card's drawings stays, that the project's install command or its lock file brings the packages back before the agent starts, that a copy Othrys took nothing from is left alone, and what the agent hears when packages are not back.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { loadTitan } from '#store/store.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { WAIT_MS } from '../setup/until.ts'
import { git } from '../setup/upgrade.ts'

const HOUR_MS = 60 * 60 * 1000
const IDLE_HOURS = 25
const HOLD_POLLS = WAIT_MS / 50
const PACKAGE = 'node_modules/pkg/index.js'
const INSTALL = `mkdir -p node_modules/pkg && echo installed > ${PACKAGE}`
// KEEP: later than any real day, and only forward from test to test, so the server never meets a time ahead of it.
let now = Date.parse('2040-01-05T10:00:00Z')
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({ idleDelay: 100 })
})

const startClock = () => {
  now += IDLE_HOURS * HOUR_MS

  return useFakeClock({
    dateOnly: true,
    now: new Date(now).toISOString(),
  })
}

type Clock = ReturnType<typeof startClock>

const waitFor = ({ gate }: { gate: string }) =>
  `polls=0; while [ ! -e '${gate}' ] && [ $polls -lt ${HOLD_POLLS} ]; do sleep 0.05; polls=$((polls + 1)); done`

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

const left = ({
  root,
  files,
}: {
  root: string
  files: string[]
}) => files.filter(file => existsSync(join(
  root,
  file,
)))

const idleCard = async ({
  titan,
  key,
  install,
  files,
}: {
  titan: Titan
  key: string
  install?: string
  files: string[]
}) => {
  const project = await createProject({
    titan,
    landing: 'branch',
    name: key,
  })

  if (install) {
    await titan.owner({
      args: [
        'project',
        'set',
        project,
        '--install',
        install,
      ],
    })
  }

  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--project',
      project,
    ],
  })
  const copy = (await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })).agent.folder as string
  const worker = await titan.agent({ cwd: copy })
  writeFileSync(
    join(
      copy,
      '.gitignore',
    ),
    'node_modules\n.venv\ndist\nbuild\n.env\ninstalls\n',
  )
  write({
    root: copy,
    files,
  })
  await until({
    what: 'the worker to finish and close',
    check: () => worker.closed && worker.answered === 1,
  })
  const { id } = await titan.task({ key })

  return {
    copy,
    id: id as string,
  }
}

const hoursLater = async ({
  clock,
  titan,
  hours = IDLE_HOURS,
}: {
  clock: Clock
  titan: Titan
  hours?: number
}) => {
  now += hours * HOUR_MS
  clock.set({ at: new Date(now).toISOString() })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      'Later',
      '--key',
      `later-${hours}`,
    ],
  })
}

const cleanupLines = async ({ task }: { task: string }) => {
  await flushLogs()

  return logFiles().flatMap(({ path }) => readFileSync(
    path,
    'utf8',
  ).split('\n'))
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(line => line.operation === 'task.cleanup' && line.taskId === task)
}

const cleanedUp = ({ id }: { id: string }) => until({
  what: 'the cleanup to finish with the copy',
  check: async () => (await cleanupLines({ task: id })).at(-1),
})

const send = ({
  titan,
  id,
  text,
}: {
  titan: Titan
  id: string
  text: string
}) => titan.owner({
  args: [
    'send',
    '--task',
    id,
    '--text',
    text,
  ],
})

const sessionsIn = ({ copy }: { copy: string }) => othrys.claude.sessions
  .filter(({ cwd }) => cwd === copy)

const heard = ({
  copy,
  text,
}: {
  copy: string
  text: string
}) => until({
  what: `the worker to hear "${text}"`,
  check: () => sessionsIn({ copy }).flatMap(({ received }) => received)
    .find(message => message.includes(text)),
})

test(
  'after a day a waiting card loses packages and builds, keeps its work and results, and gets the packages back before its agent starts',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const gate = join(
      titan.folder({ name: 'gate' }),
      'open',
    )
    const stays = [
      '.env',
      'src/new.ts',
      'build/output.log',
    ]
    const goes = [
      PACKAGE,
      'dist/index.js',
    ]
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'waits',
      install: `${waitFor({ gate })}; ${INSTALL}`,
      files: [
        ...stays,
        ...goes,
      ],
    })
    await hoursLater({
      clock,
      titan,
    })
    expect(await cleanedUp({ id })).toMatchObject({
      name: 'idle copy',
      count: 2,
    })
    expect(left({
      root: copy,
      files: [
        ...stays,
        ...goes,
      ],
    })).toEqual(stays)

    const before = sessionsIn({ copy }).length
    await send({
      titan,
      id,
      text: 'Go on with the header.',
    })
    await until({
      what: 'the install to start',
      check: () => existsSync(join(
        process.env.OTHRYS_HOME!,
        'runtime/tasks',
        id,
        'install.log',
      )),
    })
    expect(sessionsIn({ copy })).toHaveLength(before)
    writeFileSync(
      gate,
      '',
    )
    const message = await heard({
      copy,
      text: 'Go on with the header.',
    })
    expect(left({
      root: copy,
      files: goes,
    })).toEqual([PACKAGE])
    expect(message).toContain('Not there now: dist.')
    expect(message).not.toContain('failed')
  },
)

test(
  'packages with a plain folder named objects go with the others',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const goes = [
      'node_modules/axobject-query/lib/etc/objects/AlertRole.js',
      'packages/ui/node_modules/pkg/index.js',
    ]
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'objects',
      install: INSTALL,
      files: goes,
    })
    await hoursLater({
      clock,
      titan,
    })
    await cleanedUp({ id })
    expect(left({
      root: copy,
      files: goes,
    })).toEqual([])
  },
)

test(
  'the packages of one install all stay when one of them holds a Git repository without a checkout, and packages Git tracks hold nothing back',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const held = await idleCard({
      titan,
      key: 'held',
      install: INSTALL,
      files: [
        PACKAGE,
        'packages/ui/node_modules/pkg/index.js',
        'dist/index.js',
      ],
    })
    const repository = join(
      held.copy,
      'node_modules/history',
    )
    mkdirSync(repository)
    git({
      cwd: repository,
      args: [
        'init',
        '--bare',
        '--quiet',
      ],
    })
    const tracked = await idleCard({
      titan,
      key: 'tracked',
      install: INSTALL,
      files: [
        PACKAGE,
        'fixtures/node_modules/pkg/index.js',
      ],
    })
    git({
      cwd: tracked.copy,
      args: [
        'add',
        '--force',
        'fixtures',
      ],
    })
    await hoursLater({
      clock,
      titan,
    })
    await cleanedUp(held)
    await cleanedUp(tracked)
    expect(left({
      root: held.copy,
      files: [
        PACKAGE,
        'packages/ui/node_modules/pkg/index.js',
        'dist/index.js',
      ],
    })).toEqual([
      PACKAGE,
      'packages/ui/node_modules/pkg/index.js',
    ])
    expect(left({
      root: tracked.copy,
      files: [
        PACKAGE,
        'fixtures/node_modules/pkg/index.js',
      ],
    })).toEqual(['fixtures/node_modules/pkg/index.js'])
  },
)

test(
  'a waiting card whose copy was cleaned keeps every version of its drawings',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const { id } = await idleCard({
      titan,
      key: 'drawn',
      files: ['dist/index.js'],
    })
    const page = join(
      titan.folder({ name: 'limits' }),
      'index.html',
    )

    const show = ({ body }: { body: string }) => {
      writeFileSync(
        page,
        `<!doctype html><title>Limits</title>${body}`,
      )

      return titan.owner({
        args: [
          'drawing',
          '--task',
          id,
          '--page',
          page,
        ],
      })
    }

    const first = await show({ body: '<h1>First</h1>' })
    await show({ body: '<h1>Second</h1>' })
    const drawings = () => loadTitan({ titanId: titan.id }).state.cards[id]?.drawings
    const shown = drawings()
    expect(shown?.[0]?.versions).toHaveLength(2)

    await hoursLater({
      clock,
      titan,
    })
    expect(await cleanedUp({ id })).toMatchObject({
      name: 'idle copy',
      count: 1,
    })
    expect(drawings()).toEqual(shown)
    expect(await (await fetch(first.address)).text()).toContain('<h1>First</h1>')
  },
)

test(
  'a card idle for less than a day, or with a program running in its copy, keeps its packages, and nothing is installed for it',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const files = [
      PACKAGE,
      'dist/index.js',
    ]
    const cards = await Promise.all([
      'fresh',
      'served',
    ].map(key => idleCard({
      titan,
      key,
      install: `echo ran >> installs && ${INSTALL}`,
      files,
    })))
    const [
      fresh,
      served,
    ] = cards
    const program = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.resume(); process.stdout.write('ready')",
      ],
      { cwd: served!.copy },
    )
    const closed = once(
      program,
      'close',
    )
    onTestFinished(async () => {
      program.stdin.end()
      await closed
    })
    await once(
      program.stdout,
      'data',
    )

    await hoursLater({
      clock,
      titan,
      hours: 23,
    })
    await send({
      titan,
      id: fresh!.id,
      text: 'Still today.',
    })
    const message = await heard({
      copy: fresh!.copy,
      text: 'Still today.',
    })
    expect(message).not.toContain('Othrys removed')

    await hoursLater({
      clock,
      titan,
      hours: 2,
    })
    expect(await cleanedUp(served!)).toMatchObject({ status: 'skipped: a running process uses its folder' })
    expect(await cleanupLines({ task: fresh!.id })).toEqual([])

    for (const { copy } of cards) {
      expect(left({
        root: copy,
        files: [
          ...files,
          'installs',
        ],
      })).toEqual(files)
    }
  },
)

test(
  'packages stay when nothing would install them again: without a lock file, below a lock file of their own, and in another kind of environment',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const bare = await idleCard({
      titan,
      key: 'bare',
      files: [
        PACKAGE,
        'dist/index.js',
      ],
    })
    const locked = await idleCard({
      titan,
      key: 'locked',
      files: [
        'package-lock.json',
        PACKAGE,
        'packages/ui/node_modules/pkg/index.js',
        'tools/yarn.lock',
        'tools/node_modules/pkg/index.js',
        '.venv/pyvenv.cfg',
      ],
    })
    await hoursLater({
      clock,
      titan,
    })
    await cleanedUp(bare)
    await cleanedUp(locked)
    expect(left({
      root: bare.copy,
      files: [
        PACKAGE,
        'dist/index.js',
      ],
    })).toEqual([PACKAGE])
    expect(left({
      root: locked.copy,
      files: [
        PACKAGE,
        'packages/ui/node_modules/pkg/index.js',
        'tools/node_modules/pkg/index.js',
        '.venv/pyvenv.cfg',
      ],
    })).toEqual([
      'tools/node_modules/pkg/index.js',
      '.venv/pyvenv.cfg',
    ])

    const bin = titan.folder({ name: 'npm-bin' })
    writeFileSync(
      join(
        bin,
        'npm',
      ),
      `#!/bin/sh\n[ "$*" = ci ] && ${INSTALL}\n`,
      { mode: 0o755 },
    )
    vi.stubEnv(
      'PATH',
      `${bin}:${process.env.PATH}`,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    await send({
      titan,
      id: locked.id,
      text: 'Use the lock file.',
    })
    expect(await heard({
      copy: locked.copy,
      text: 'Use the lock file.',
    })).toContain('Not there now: packages/ui/node_modules.')
    expect(readFileSync(
      join(
        locked.copy,
        PACKAGE,
      ),
      'utf8',
    )).toBe('installed\n')
  },
)

test(
  'a failed install lets the agent start, and its first message that is no command says once where the output is',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'broken',
      install: 'echo no network; echo ran >> installs; exit 3',
      files: [PACKAGE],
    })
    await hoursLater({
      clock,
      titan,
    })
    await cleanedUp({ id })
    await send({
      titan,
      id,
      text: '/status',
    })
    expect(await heard({
      copy,
      text: '/status',
    })).not.toContain('Othrys removed')
    await send({
      titan,
      id,
      text: 'First message.',
    })
    const first = await heard({
      copy,
      text: 'First message.',
    })
    const log = /its output is in (\S+)\. Not there now: node_modules\./.exec(first)?.[1]
    expect(readFileSync(
      log!,
      'utf8',
    )).toBe('no network\n')
    await until({
      what: 'the worker to close again',
      check: () => sessionsIn({ copy }).every(({ closed }) => closed),
    })

    await send({
      titan,
      id,
      text: 'Second message.',
    })
    expect(await heard({
      copy,
      text: 'Second message.',
    })).not.toContain('Othrys removed')
    expect(readFileSync(
      join(
        copy,
        'installs',
      ),
      'utf8',
    )).toBe('ran\n')
  },
)

const hold = ({
  titan,
  command,
  naming,
  order,
}: {
  titan: Titan
  command: 'rm' | 'find'
  naming: string
  order?: string
}) => {
  const bin = titan.folder({ name: `${command}-bin` })
  const held = join(
    bin,
    'held',
  )
  const gate = join(
    bin,
    'open',
  )
  const program = command === 'rm' ? '/bin/rm' : '/usr/bin/find'
  writeFileSync(
    join(
      bin,
      command,
    ),
    [
      '#!/bin/sh',
      `case "$*" in *'${naming}'*) ;; *) exec ${program} "$@";; esac`,
      `touch '${held}'`,
      waitFor({ gate }),
      `${program} "$@"`,
      order ? `echo removed >> '${order}'` : '',
    ].join('\n'),
    { mode: 0o755 },
  )
  vi.stubEnv(
    'PATH',
    `${bin}:${process.env.PATH}`,
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  return {
    held: () => until({
      what: `the cleanup to run ${command}`,
      check: () => existsSync(held),
    }),
    release: () => writeFileSync(
      gate,
      '',
    ),
  }
}

const recordOf = ({ copy }: { copy: string }) => join(
  git({
    cwd: copy,
    args: [
      'rev-parse',
      '--absolute-git-dir',
    ],
  }),
  'othrys-removed-packages.json',
)

test(
  'a message during the cleanup waits for the folder on its way out, and what a killed server had taken comes back too',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const order = join(
      titan.folder({ name: 'order' }),
      'steps',
    )
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'woken',
      install: `echo installed >> '${order}'; ${INSTALL}`,
      files: [
        PACKAGE,
        'dist/index.js',
      ],
    })
    const removal = hold({
      titan,
      command: 'rm',
      naming: `${copy}.`,
      order,
    })
    await hoursLater({
      clock,
      titan,
    })
    await removal.held()
    await send({
      titan,
      id,
      text: 'Wake up.',
    })
    removal.release()
    await heard({
      copy,
      text: 'Wake up.',
    })
    expect(left({
      root: copy,
      files: [PACKAGE],
    })).toEqual([PACKAGE])
    expect(readFileSync(
      order,
      'utf8',
    )).toBe('removed\ninstalled\n')
    expect(git({
      cwd: copy,
      args: [
        'status',
        '--porcelain',
      ],
    })).toBe('?? .gitignore')
    await until({
      what: 'the worker to close again',
      check: () => sessionsIn({ copy }).every(({ closed }) => closed),
    })

    const half = `${copy}.0a1b2c3d-0000-4000-8000-000000000000.removing`
    renameSync(
      join(
        copy,
        'node_modules',
      ),
      half,
    )
    const { project } = (await titan.owner({
      args: [
        'task',
        'show',
        'woken',
        '--full',
      ],
    })).task.copy
    writeFileSync(
      recordOf({ copy }),
      JSON.stringify({
        project,
        folders: ['node_modules'],
      }),
    )
    await othrys.restart({ restored: titan })
    await send({
      titan,
      id,
      text: 'After the restart.',
    })
    await heard({
      copy,
      text: 'After the restart.',
    })
    expect(left({
      root: copy,
      files: [PACKAGE],
    })).toEqual([PACKAGE])
    await until({
      what: 'the half deleted folder to go',
      check: () => !existsSync(half),
    })
  },
)

test(
  'a card finished while a folder of its copy is aside for the last check still gives the copy back',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'closes',
      install: INSTALL,
      files: [PACKAGE],
    })
    rmSync(join(
      copy,
      '.gitignore',
    ))
    const common = git({
      cwd: copy,
      args: [
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ],
    })
    writeFileSync(
      join(
        common,
        'info/exclude',
      ),
      'node_modules\n',
    )
    const check = hold({
      titan,
      command: 'find',
      naming: '.checking',
    })
    await hoursLater({
      clock,
      titan,
    })
    await check.held()
    const finished = titan.owner({
      args: [
        'outcome',
        id,
        'done',
      ],
    })
    await until({
      what: 'the card to be done',
      check: () => loadTitan({ titanId: titan.id }).state.cards[id]?.doneAt,
    })
    check.release()
    await finished
    const settled = await until({
      what: 'the copy to be settled',
      check: async () => {
        const { copy } = (await titan.owner({
          args: [
            'task',
            'show',
            'closes',
            '--full',
          ],
        })).task

        return copy.state === 'active' ? undefined : copy
      },
    })
    expect(settled).toMatchObject({ state: 'removed' })
  },
)

test(
  'an install that is stopped is run again at the next start',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const tools = titan.folder({ name: 'tools' })
    const first = join(
      tools,
      'first',
    )
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'stopped',
      install: `if [ ! -e '${first}' ]; then touch '${first}'; ${waitFor({
        gate: join(
          tools,
          'never',
        ),
      })}; exit 1; fi; ${INSTALL}`,
      files: [PACKAGE],
    })
    await hoursLater({
      clock,
      titan,
    })
    await cleanedUp({ id })
    await send({
      titan,
      id,
      text: 'Start and stop.',
    })
    await until({
      what: 'the first install to run',
      check: () => existsSync(first),
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        id,
      ],
    })
    await send({
      titan,
      id,
      text: 'Go on now.',
    })
    expect(await heard({
      copy,
      text: 'Go on now.',
    })).not.toContain('Othrys removed')
    expect(left({
      root: copy,
      files: [PACKAGE],
    })).toEqual([PACKAGE])
  },
)

test(
  'another card started by command in an emptied copy gets the packages back too, and hears what is missing',
  async () => {
    const clock = startClock()
    const titan = await othrys.titan()
    const {
      copy,
      id,
    } = await idleCard({
      titan,
      key: 'emptied',
      install: INSTALL,
      files: [
        PACKAGE,
        'dist/index.js',
      ],
    })
    await hoursLater({
      clock,
      titan,
    })
    await cleanedUp({ id })
    const seen = join(
      titan.folder({ name: 'command' }),
      'seen',
    )
    await titan.owner({
      args: [
        'titan',
        'set',
        '--command',
        `{ cat ${PACKAGE}; printenv OTHRYS_PROMPT; } > '${seen}.new'; mv '${seen}.new' '${seen}'`,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'second',
        '--title',
        'Second',
        '--folder',
        copy,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'second',
        '--via',
        'command',
      ],
    })
    await until({
      what: 'the command to run',
      check: () => existsSync(seen),
    })
    const text = readFileSync(
      seen,
      'utf8',
    )
    expect(text).toMatch(/^installed\n/)
    expect(text).toContain('Not there now: dist.')
  },
)
