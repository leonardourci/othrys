// Runs for: apps/server/tasks, apps/server/projects
// Holds: what `othrys clean` lists for a closed task: caches, Python environments, pushed clones, the entries of its temp folder and the packages of its kept copy, why each checkout with work of its own, linked file, phone release or folder in use stays, and that the cleanup deletes exactly what the list let go, except a clone whose commits its remote no longer has or whose remote does not answer. The copy of a closed task is saved, checked and removed, its card's command brings the work back, a copy that changes during its save or whose save cannot be read back stays, and a server killed in between leaves the copy or the save. A cleanup due at a start waits for the check of the kept copies. Files Git ignores and new files too big for it wait in the task's private `from-copy` folder, old links into a removed copy still open, and a copy that goes back to the pool keeps only what the project folder has too.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { readSettings } from '#settings/store.ts'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { editSettings } from '../setup/settings-file.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { git } from '../setup/upgrade.ts'

const CACHE_MARK = 'Signature: 8a477f597d28d172789f06886806bc55\n'
// KEEP: the clones name https://example.test/, which Git reads from this folder.
const remotes = join(
  process.env.TMPDIR!,
  'remotes',
)
let othrys: Othrys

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

beforeAll(async () => {
  othrys = await startOthrys()
  git({
    cwd: process.env.TMPDIR!,
    args: [
      'config',
      '--global',
      `url.${remotes}/.insteadOf`,
      'https://example.test/',
    ],
  })
})

const cleanAfter = async ({ hours }: { hours: number }) => {
  editSettings({
    change: ({ document }) => {
      document.global.doneAfterHours = hours
    },
  })
  await until({
    what: `closed tasks to wait ${hours} hours`,
    check: () => readSettings().settings.doneAfterHours === hours,
  })
}

const HELD_BACK_HOURS = 1000
const LONGER_THAN_THE_CLEANUP_LOOKS_S = 5

beforeEach(() => cleanAfter({ hours: HELD_BACK_HOURS }))

const write = ({
  root,
  files,
}: {
  root: string
  files: Record<string, string>
}) => {
  for (const [
    file,
    text,
  ] of Object.entries(files)) {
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
      text,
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

  return {
    folder: join(
      process.env.OTHRYS_HOME!,
      'runtime/tasks',
      id,
    ),
    temp: tempFolderPath({ task: id }),
  }
}

const close = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => titan.owner({
  args: [
    'outcome',
    key,
    'done',
  ],
})

const listed = async ({
  titan,
  key,
  root,
}: {
  titan: Titan
  key: string
  root: string
}) => {
  const {
    goes,
    stays,
  } = await titan.owner({
    args: [
      'clean',
      '--task',
      key,
    ],
  }) as {
    goes: { path: string }[]
    stays: {
      path: string
      reason: string
    }[]
  }
  const inside = ({ path }: { path: string }) => path.startsWith(`${root}/`)
  const name = ({ path }: { path: string }) => path.slice(root.length + 1)

  return {
    goes: goes.filter(inside).map(name)
      .sort(),
    stays: Object.fromEntries(stays.filter(inside).map(item => [
      name(item),
      item.reason,
    ])),
    whole: stays.find(({ path }) => path === root)?.reason,
  }
}

const pushedClone = ({
  path,
  files = {},
  remote = `https://example.test/${basename(path)}.git`,
}: {
  path: string
  files?: Record<string, string>
  remote?: string
}) => {
  const bare = join(
    remotes,
    `${basename(path)}.git`,
  )
  git({
    cwd: process.env.TMPDIR!,
    args: [
      'init',
      '-q',
      '--bare',
      bare,
    ],
  })
  write({
    root: path,
    files: {
      '.gitignore': 'node_modules\n.env\n',
      'before.png': 'picture',
    },
  })

  for (const args of [
    [
      'init',
      '-q',
      '-b',
      'pr-media',
    ],
    [
      'add',
      '.',
    ],
    [
      'commit',
      '-q',
      '-m',
      'pictures',
    ],
    [
      'remote',
      'add',
      'origin',
      remote,
    ],
    [
      'push',
      '-q',
      bare,
      '+pr-media',
    ],
    [
      'update-ref',
      'refs/remotes/origin/pr-media',
      'HEAD',
    ],
  ]) {
    git({
      cwd: path,
      args,
    })
  }

  write({
    root: path,
    files,
  })
}

test(
  'the list names what can be made again and keeps every checkout with work of its own, without deleting anything',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'closed',
    })
    write({
      root: folder,
      files: {
        'node_modules/pkg/index.js': 'code',
        'rust/target/CACHEDIR.TAG': CACHE_MARK,
        'rust/target/debug/app': 'binary',
        'fake/CACHEDIR.TAG': 'my notes',
        'tools/env/pyvenv.cfg': 'home = /usr/bin',
        'notes/plan.md': 'plan',
        'phone/.gitignore': 'build\ndist\n',
        'phone/android/app/build/outputs/mapping/release/mapping.txt': 'a -> b',
        'phone/android/app/build/dist/part.js': 'built',
        'phone/build/shop.aab': 'store package',
        'phone/ios/build/Shop.ipa': 'store package',
        'phone/web/build/index.js': 'built',
      },
    })
    git({
      cwd: join(
        folder,
        'phone',
      ),
      args: [
        'init',
        '-q',
      ],
    })
    const clone = ({ name }: { name: string }) => join(
      folder,
      'clones',
      name,
    )
    pushedClone({
      path: clone({ name: 'pushed' }),
      files: { 'node_modules/pkg/index.js': 'code' },
    })
    pushedClone({
      path: clone({ name: 'secret' }),
      files: { '.env': 'KEY=1' },
    })
    pushedClone({
      path: clone({ name: 'changed' }),
      files: { 'after.png': 'new picture' },
    })
    pushedClone({
      path: clone({ name: 'local' }),
      remote: folder,
    })
    pushedClone({ path: clone({ name: 'unpushed' }) })
    git({
      cwd: clone({ name: 'unpushed' }),
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'not pushed',
      ],
    })
    pushedClone({ path: clone({ name: 'stashed' }) })
    write({
      root: clone({ name: 'stashed' }),
      files: { 'before.png': 'other picture' },
    })
    git({
      cwd: clone({ name: 'stashed' }),
      args: [
        'stash',
        'push',
        '-q',
      ],
    })
    expect(await titan.ownerRefused({
      args: [
        'clean',
        '--task',
        'closed',
      ],
    })).toMatchObject({ error: expect.stringContaining('is not closed') })

    await close({
      titan,
      key: 'closed',
    })
    expect(await listed({
      titan,
      key: 'closed',
      root: folder,
    })).toEqual({
      goes: [
        'clones/pushed',
        'node_modules',
        'phone/web/build',
        'rust/target',
        'tools/env',
      ],
      stays: {
        phone: 'it has uncommitted changes',
        'phone/android/app/build': 'it holds a phone app\'s release files',
        'phone/build': 'it holds a phone app\'s release files',
        'phone/ios/build': 'it holds a phone app\'s release files',
        'clones/changed': 'it has uncommitted changes',
        'clones/local': 'it has no remote outside this computer',
        'clones/secret': 'git ignores .env, which only exists here',
        'clones/stashed': 'it has stashed work',
        'clones/unpushed': 'it has commits no remote branch has',
      },
      whole: undefined,
    })
    expect(existsSync(join(
      folder,
      'node_modules/pkg/index.js',
    ))).toBe(true)
    expect(existsSync(clone({ name: 'pushed' }))).toBe(true)
  },
)

test(
  'a temp folder goes entry by entry, keeps linked files and unsaved checkouts but no file that only a package names, and stays whole while a program has it as TMPDIR',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      temp,
    } = await saveTask({
      titan,
      key: 'temp',
    })
    write({
      root: temp,
      files: {
        'run.log': 'log',
        'scratch/notes.txt': 'notes',
        'report.html': 'report',
        'store/shop.aab': 'store package',
      },
    })
    pushedClone({
      path: join(
        temp,
        'pictures',
      ),
    })
    pushedClone({
      path: join(
        temp,
        'baseline/shop',
      ),
      files: { 'fix.ts': 'unsaved' },
    })
    git({
      cwd: temp,
      args: [
        'init',
        '-q',
        '--bare',
        'remote.git',
      ],
    })
    write({
      root: process.env.OTHRYS_HOME!,
      files: {
        'documents/temp-report.md': `[Report](${temp}/report.html)\n`,
        [`titans/${titan.id}/agent/work/shop/node_modules/pkg/readme.md`]: `[Log](${temp}/run.log)\n`,
      },
    })
    write({
      root: folder,
      files: { 'node_modules/pkg/index.js': 'code' },
    })
    await close({
      titan,
      key: 'temp',
    })
    const list = () => listed({
      titan,
      key: 'temp',
      root: temp,
    })
    expect(await list()).toEqual({
      goes: [
        'pictures',
        'run.log',
        'scratch',
      ],
      stays: {
        baseline: 'baseline/shop: it has uncommitted changes',
        'remote.git': 'it holds a git repository without a checkout',
        'report.html': 'a card or document links to it',
        store: 'it holds a phone app\'s release files',
      },
      whole: undefined,
    })

    const program = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.resume(); process.stdout.write('ready')",
      ],
      {
        env: {
          ...process.env,
          TMPDIR: temp,
        },
      },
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
    expect(await list()).toEqual({
      goes: [],
      stays: {},
      whole: 'a running process uses its folder',
    })
  },
)

const startCopy = async ({
  titan,
  key,
  project: existing,
}: {
  titan: Titan
  key: string
  project?: string
}) => {
  const project = existing ?? await createProject({
    titan,
    landing: 'branch',
    name: key,
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Copy ${key}`,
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
  await until({
    what: 'the first turn',
    check: () => worker.answered === 1,
  })

  return copy
}

const closeKeepingCopy = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  await close({
    titan,
    key,
  })
  await until({
    what: 'the copy to be kept',
    check: async () => (await titan.owner({
      args: [
        'task',
        'show',
        key,
        '--full',
      ],
    })).task.copy.state === 'flagged',
  })
}

test(
  'the kept copy of a closed task is listed with its packages, and stays while it holds another checkout or another copy links to its packages',
  async () => {
    const titan = await othrys.titan()
    const copy = await startCopy({
      titan,
      key: 'kept',
    })
    write({
      root: copy,
      files: {
        '.gitignore': 'node_modules\ndist\n.env\n',
        '.env': 'KEY=1',
        'dist/index.js': 'built',
        'node_modules/pkg/index.js': 'code',
        'src/new.ts': 'unsaved',
      },
    })
    await closeKeepingCopy({
      titan,
      key: 'kept',
    })
    const list = () => listed({
      titan,
      key: 'kept',
      root: copy,
    })
    const packagesAndBuild = {
      goes: [
        'dist',
        'node_modules',
      ],
      stays: {},
      whole: undefined,
    }
    expect(await list()).toEqual(packagesAndBuild)

    const inner = join(
      copy,
      'tools/inner',
    )
    mkdirSync(
      inner,
      { recursive: true },
    )
    git({
      cwd: inner,
      args: [
        'init',
        '-q',
      ],
    })
    expect((await list()).whole).toBe('tools/inner is another checkout')
    rmSync(
      inner,
      { recursive: true },
    )

    const submodules = join(
      copy,
      '.gitmodules',
    )
    writeFileSync(
      submodules,
      '[submodule "docs"]\n',
    )
    expect((await list()).whole).toBe('it has submodules')
    rmSync(submodules)

    expect(await list()).toEqual(packagesAndBuild)

    const neighbour = `${copy}2`
    mkdirSync(neighbour)
    const program = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.resume(); process.stdout.write('ready')",
      ],
      { cwd: neighbour },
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
    expect((await list()).whole).toBeUndefined()

    const other = join(
      dirname(copy),
      'kept-99',
    )
    mkdirSync(other)
    symlinkSync(
      join(
        copy,
        'node_modules',
      ),
      join(
        other,
        'node_modules',
      ),
      'dir',
    )
    expect(await list()).toEqual({
      goes: [],
      stays: {},
      whole: 'another task uses its folder',
    })
  },
)

test(
  'the cleanup deletes exactly what the list let go, except a clone whose commits its remote no longer has or whose remote does not answer, and moves what Git ignored in the copy',
  async () => {
    const titan = await othrys.titan()
    const copy = await startCopy({
      titan,
      key: 'cleaned',
    })
    const { id } = await titan.task({ key: 'cleaned' })
    const folder = join(
      process.env.OTHRYS_HOME!,
      'runtime/tasks',
      id,
    )
    const temp = tempFolderPath({ task: id })
    write({
      root: copy,
      files: {
        '.gitignore': 'node_modules\nbuild\n.env\n',
        '.env': 'KEY=1',
        'android/build/shop.aab': 'store package',
        'build/index.js': 'built',
        'node_modules/pkg/index.js': 'code',
        'src/new.ts': 'unsaved',
      },
    })
    write({
      root: folder,
      files: {
        'node_modules/pkg/index.js': 'code',
        'notes/plan.md': 'plan',
        'rust/target/CACHEDIR.TAG': CACHE_MARK,
        'rust/target/debug/app': 'binary',
        'tools/env/pyvenv.cfg': 'home = /usr/bin',
      },
    })
    pushedClone({
      path: join(
        folder,
        'pictures',
      ),
    })
    pushedClone({
      path: join(
        folder,
        'drafts',
      ),
      files: { 'after.png': 'new picture' },
    })
    write({
      root: temp,
      files: {
        'run.log': 'log',
        'scratch/data.json': '{}',
        'go/mod/pkg.go': 'package pkg',
      },
    })
    chmodSync(
      join(
        temp,
        'go/mod',
      ),
      0o555,
    )
    const worktree = join(
      temp,
      'side',
    )
    git({
      cwd: copy,
      args: [
        'worktree',
        'add',
        '-q',
        '-b',
        'side-work',
        worktree,
      ],
    })
    pushedClone({
      path: join(
        temp,
        'baseline',
      ),
      files: { 'fix.ts': 'unsaved' },
    })
    const deletedThere = join(
      folder,
      'closed-pr',
    )
    const silent = join(
      temp,
      'silent',
    )
    pushedClone({ path: deletedThere })
    pushedClone({ path: silent })
    await closeKeepingCopy({
      titan,
      key: 'cleaned',
    })
    const { goes } = await titan.owner({
      args: [
        'clean',
        '--task',
        'cleaned',
      ],
    }) as {
      goes: {
        path: string
        from: string
      }[]
    }
    const allFiles = () => [
      copy,
      folder,
      temp,
    ].filter(existsSync).flatMap(root => readdirSync(
      root,
      {
        recursive: true,
        withFileTypes: true,
      },
    ).filter(entry => entry.isFile() && !entry.parentPath.includes('/.git'))
      .map(entry => join(
        entry.parentPath,
        entry.name,
      )))
      .filter(path => path !== join(
        folder,
        'cleaned.json',
      ))
      .sort()
    const before = allFiles()
    expect(goes.map(({ path }) => path).sort()).toEqual([
      copy,
      join(
        copy,
        'build',
      ),
      join(
        copy,
        'node_modules',
      ),
      deletedThere,
      join(
        folder,
        'node_modules',
      ),
      join(
        folder,
        'pictures',
      ),
      join(
        folder,
        'rust/target',
      ),
      join(
        folder,
        'tools/env',
      ),
      join(
        temp,
        'run.log',
      ),
      join(
        temp,
        'scratch',
      ),
      join(
        temp,
        'go',
      ),
      silent,
      worktree,
    ].sort())
    expect(goes.filter(({ from }) => from.endsWith('asks the remote first')).map(({ path }) => path)
      .sort()).toEqual([
      deletedThere,
      join(
        folder,
        'pictures',
      ),
      silent,
    ].sort())

    git({
      cwd: join(
        remotes,
        'closed-pr.git',
      ),
      args: [
        'update-ref',
        '-d',
        'refs/heads/pr-media',
      ],
    })
    rmSync(
      join(
        remotes,
        'silent.git',
      ),
      { recursive: true },
    )
    const stayed = [
      deletedThere,
      silent,
    ]
    const gone = goes.map(({ path }) => path).filter(path => !stayed.includes(path))

    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    await until({
      what: 'the cleanup to finish',
      check: () => existsSync(join(
        folder,
        'cleaned.json',
      )),
    })
    const moved = [
      '.env',
      'android/build/shop.aab',
    ].map(file => join(
      folder,
      'from-copy',
      file,
    ))
    const left = before.filter(file => !gone.some(path => file === path || file.startsWith(`${path}/`)))
    expect(allFiles()).toEqual([
      ...left,
      ...moved,
    ].sort())
    const line = await until({
      what: 'the cleanup to be logged',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('drafts: it has uncommitted changes')
    expect(line.status).not.toContain('android/build')
    expect(git({
      cwd: titan.folder({ name: 'cleaned' }),
      args: [
        'worktree',
        'list',
      ],
    })).not.toContain(worktree)
  },
)

const closeWithWork = async ({
  titan,
  key,
  files = {},
}: {
  titan: Titan
  key: string
  files?: Record<string, string>
}) => {
  const copy = await startCopy({
    titan,
    key,
  })
  write({
    root: copy,
    files: {
      '.gitignore': 'node_modules\n.env*\n.drawings\n',
      'node_modules/pkg/index.js': 'code',
      'src/done.ts': 'committed',
    },
  })
  git({
    cwd: copy,
    args: [
      'add',
      '.',
    ],
  })
  git({
    cwd: copy,
    args: [
      'commit',
      '-q',
      '-m',
      'Half the work',
    ],
  })
  write({
    root: copy,
    files: {
      'src/new.ts': 'unsaved',
      ...files,
    },
  })
  await closeKeepingCopy({
    titan,
    key,
  })
  const { id } = await titan.task({ key })

  return {
    copy,
    id: id as string,
    project: titan.folder({ name: key }),
  }
}

const copyOf = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => (await titan.owner({
  args: [
    'task',
    'show',
    key,
    '--full',
  ],
})).task.copy as {
  path: string
  state: string
  reason: string
}

const removedCopy = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => until({
  what: `the copy of ${key} to be removed`,
  check: async () => {
    const copy = await copyOf({
      titan,
      key,
    })

    return copy.state === 'removed' && copy
  },
})

const savedRefs = ({ project }: { project: string }) => git({
  cwd: project,
  args: [
    'for-each-ref',
    '--format=%(refname)',
    'refs/othrys/discarded',
  ],
}).split('\n')
  .filter(Boolean)

const savedFile = ({
  project,
  ref,
  file,
}: {
  project: string
  ref: string
  file: string
}) => git({
  cwd: project,
  args: [
    'show',
    `${ref}:${file}`,
  ],
})

const fromCopy = ({ id }: { id: string }) => join(
  process.env.OTHRYS_HOME!,
  'runtime/tasks',
  id,
  'from-copy',
)

const pathWith = ({
  titan,
  command = 'git',
  script,
}: {
  titan: Titan
  command?: 'git' | 'du'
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
  'the cleanup saves the work of a closed task\'s copy, removes the copy, and the card says how to get the work back in one command',
  async () => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
      project,
    } = await closeWithWork({
      titan,
      key: 'saved',
    })
    const { goes } = await titan.owner({
      args: [
        'clean',
        '--task',
        'saved',
      ],
    }) as {
      goes: {
        path: string
        from: string
      }[]
    }
    expect(goes.find(({ path }) => path === copy)?.from).toMatch(/, saves its work first$/)

    await cleanAfter({ hours: 0 })
    const { reason } = await removedCopy({
      titan,
      key: 'saved',
    })
    const ref = `refs/othrys/discarded/${id}`
    expect(existsSync(copy)).toBe(false)
    expect(savedRefs({ project })).toEqual([ref])

    for (const all of [
      '--all',
      '--tags',
    ]) {
      git({
        cwd: project,
        args: [
          'push',
          '-q',
          'origin',
          all,
        ],
      })
    }

    expect(git({
      cwd: project,
      args: [
        'ls-remote',
        'origin',
        'refs/othrys/*',
      ],
    })).toBe('')
    expect(reason).toContain(ref)
    const state = () => readFileSync(
      join(
        taskFolder({ task: id }),
        'state.md',
      ),
      'utf8',
    )
    await until({
      what: 'the task state to name the saved work',
      check: () => state().includes(ref),
    })

    const command = /`(git .+?)`/.exec(reason)![1]!
    execFileSync(
      '/bin/sh',
      [
        '-c',
        command,
      ],
      { stdio: 'ignore' },
    )
    const restored = command.split(' ').at(-2)!
    expect(readFileSync(
      join(
        restored,
        'src/new.ts',
      ),
      'utf8',
    )).toBe('unsaved')
    expect(git({
      cwd: restored,
      args: [
        'log',
        '-1',
        '--format=%s',
        'HEAD~1',
      ],
    })).toBe('Half the work')

    await titan.owner({
      args: [
        'outcome',
        'saved',
        '--clear',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'detach',
        'saved',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'saved',
      ],
    })
    expect(await copyOf({
      titan,
      key: 'saved',
    })).toMatchObject({
      state: 'active',
      reason: expect.stringContaining(ref),
    })

    await titan.owner({
      args: [
        'task',
        'merge',
        'saved',
      ],
    })
    await close({
      titan,
      key: 'saved',
    })
    expect((await removedCopy({
      titan,
      key: 'saved',
    })).reason).toContain(ref)
  },
)

test.each([
  {
    when: 'changes after its save',
    key: 'changed',
    script: ({ copy }: { copy: string }) => `case "$*" in *update-ref*) echo later > '${copy}/src/later.ts';; esac`,
    reason: 'it changed while its work was saved',
  },
  {
    when: 'has a save that cannot be read back',
    key: 'unreadable',
    script: () => 'case "$*" in *update-ref*) exit 0;; esac',
    reason: 'its saved work could not be read back from',
  },
])(
  'a copy that $when stays where it was, with all its files',
  async ({
    key,
    script,
    reason,
  }) => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
    } = await closeWithWork({
      titan,
      key,
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      script: script({ copy }),
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to leave the copy',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain(reason)
    expect((await copyOf({
      titan,
      key,
    })).state).toBe('flagged')
    expect(readFileSync(
      join(
        copy,
        'src/new.ts',
      ),
      'utf8',
    )).toBe('unsaved')
    expect(existsSync(join(
      copy,
      'src/later.ts',
    ))).toBe(key === 'changed')
  },
)

test.each([
  {
    when: 'while the saved copy is aside',
    key: 'crash-aside',
    script: 'case "$2:$*" in *.checking:*status*) kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac',
    copyIsBack: true,
  },
  {
    when: 'after the files Git ignores left the saved copy',
    key: 'crash-moved',
    script: 'case "$*" in *"worktree move"*.removing) kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac',
    copyIsBack: true,
  },
  {
    when: 'right after the saved copy is gone',
    key: 'crash-gone',
    script: 'case "$*" in *"worktree remove"*) /usr/bin/git "$@"; kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac',
    copyIsBack: false,
  },
])(
  'a server killed $when leaves the copy or its save, and the next cleanup ends with one save the card names',
  async ({
    key,
    script,
    copyIsBack,
  }) => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
      project,
    } = await closeWithWork({
      titan,
      key,
      files: { '.env': 'KEY=1' },
    })
    write({
      root: process.env.OTHRYS_HOME!,
      files: { [`documents/${key}.md`]: `[New code](${copy}/src/new.ts)\n` },
    })
    const isCheckout = () => existsSync(join(
      copy,
      '.git',
    ))
    await othrys.stop()
    onTestFinished(() => othrys.restart())
    const setHours = ({ hours }: { hours: number }) => editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = hours
      },
    })
    setHours({ hours: 0 })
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
          PATH: pathWith({
            titan,
            script: `case "$*" in *'${copy}'*) ${script};; esac`,
          }),
        },
        stdio: 'ignore',
      },
    )
    const ended = once(
      server,
      'exit',
    )
    onTestFinished(async () => {
      server.kill('SIGKILL')
      await ended
    })
    const left = await until({
      what: 'the server to be killed or to leave the copy',
      check: async () => server.signalCode ?? (await cleanupLines({ task: id })).at(-1)?.status,
    })
    expect(left).toBe('SIGKILL')
    const ref = `refs/othrys/discarded/${id}`
    expect(isCheckout()).toBe(false)
    expect(savedFile({
      project,
      ref,
      file: 'src/new.ts',
    })).toBe('unsaved')

    setHours({ hours: 1000 })
    await othrys.restart({ restored: titan })
    await until({
      what: 'the next start to settle the copy',
      check: async () => copyIsBack ? isCheckout() : (await copyOf({
        titan,
        key,
      })).state === 'removed',
    })
    await cleanAfter({ hours: 0 })
    const { reason } = await removedCopy({
      titan,
      key,
    })
    expect(reason).toContain(ref)
    expect(savedRefs({ project })).toEqual([ref])
    expect(isCheckout()).toBe(false)
    expect(readFileSync(
      join(
        fromCopy({ id }),
        '.env',
      ),
      'utf8',
    )).toBe('KEY=1')
    expect(readFileSync(
      join(
        copy,
        'src/new.ts',
      ),
      'utf8',
    )).toBe('unsaved')
  },
)

test(
  'a cleanup due at a server start waits for the check of the kept copies, whose git it would take for a program in the copy',
  async () => {
    const titan = await othrys.titan()
    const { id } = await closeWithWork({
      titan,
      key: 'checked-late',
    })
    const held = join(
      titan.folder({ name: 'held-check' }),
      'held',
    )
    const path = process.env.PATH
    onTestFinished(() => {
      process.env.PATH = path
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        process.env.PATH = pathWith({
          titan,
          script: `case "$*" in *untracked-files=normal*) [ -e '${held}' ] || { touch '${held}'; sleep ${LONGER_THAN_THE_CLEANUP_LOOKS_S}; };; esac`,
        })
        editSettings({
          change: ({ document }) => {
            document.global.doneAfterHours = 0
          },
        })
      },
    })
    const line = await until({
      what: 'the cleanup to end',
      check: async () => (await cleanupLines({ task: id })).at(0),
    })
    expect(existsSync(held)).toBe(true)
    expect(line.status).toMatch(/^cleaned/)
    expect((await copyOf({
      titan,
      key: 'checked-late',
    })).state).toBe('removed')
  },
)

test(
  'files Git ignored in a removed copy wait in a private folder of the task, old links into the copy still open, and an export leaves them out',
  async () => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
      project,
    } = await closeWithWork({
      titan,
      key: 'ignored',
      files: {
        '.env': 'KEY=only-here',
        '.env.shared': 'KEY=shared',
        '.drawings/page.html': '<link href="page.css">',
        '.drawings/page.css': 'body {}',
        'notes/plan.md': 'plan',
        'notes/picture.svg': '<svg/>',
      },
    })
    write({
      root: project,
      files: { '.env.shared': 'KEY=shared' },
    })
    chmodSync(
      join(
        copy,
        '.env',
      ),
      0o600,
    )
    const linked = [
      '.drawings/page.html',
      'notes/plan.md',
      'src/done.ts',
    ]
    write({
      root: process.env.OTHRYS_HOME!,
      files: {
        'documents/linked-copy.md': [
          ...linked,
          'src/done.ts/below-a-file',
        ].map(file => `[${file}](${copy}/${file}).\n`).join(''),
      },
    })
    await cleanAfter({ hours: 0 })
    const { reason } = await removedCopy({
      titan,
      key: 'ignored',
    })
    const folder = fromCopy({ id })
    const mode = ({ path }: { path: string }) => statSync(path).mode & 0o777
    expect(reason).toContain(`files kept outside Git are in \`${folder}\`: \`.env\`, `)
    expect(reason).toContain('`.drawings`')
    expect(mode({ path: folder })).toBe(0o700)
    expect(mode({
      path: join(
        folder,
        '.env',
      ),
    })).toBe(0o600)
    expect(readdirSync(folder).sort()).toEqual([
      '.drawings',
      '.env',
      'notes',
      'src',
    ])

    for (const file of [
      ...linked,
      '.drawings/page.css',
      'notes/picture.svg',
    ]) {
      expect(existsSync(join(
        copy,
        file,
      ))).toBe(true)
    }

    write({
      root: folder,
      files: { '.drawings/node_modules/pkg/index.js': 'code' },
    })
    const {
      goes,
      stays,
    } = await titan.owner({
      args: [
        'clean',
        '--task',
        'ignored',
      ],
    }) as {
      goes: { path: string }[]
      stays: {
        path: string
        bytes: number
      }[]
    }
    expect(stays.find(({ path }) => path === folder)?.bytes).toBeGreaterThan(0)
    expect(goes.filter(({ path }) => path.startsWith(folder))).toEqual([])

    const out = join(
      titan.folder({ name: 'export' }),
      'home.json',
    )
    await titan.owner({
      args: [
        'export',
        '--out',
        out,
      ],
    })
    expect(readFileSync(
      out,
      'utf8',
    )).not.toContain('only-here')
  },
)

test(
  'a landed copy gives the next task only what the project folder has too, whether it goes back to the pool or is removed',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
      name: 'pooled',
    })
    write({
      root: project,
      files: {
        '.git/info/exclude': 'node_modules\n.env*\n.scratch\n',
        '.env.shared': 'KEY=shared',
      },
    })
    const keys = [
      'pool-first',
      'pool-second',
      'pool-third',
    ]
    const copies: string[] = []

    for (const key of keys) {
      const copy = await startCopy({
        titan,
        key,
        project,
      })
      write({
        root: copy,
        files: {
          '.env': `KEY=${key}`,
          '.env.shared': 'KEY=shared',
          '.scratch/node_modules/pkg/index.js': 'code',
          '.scratch/notes.md': 'notes',
          'node_modules/pkg/index.js': 'code',
        },
      })
      copies.push(copy)
    }

    for (const key of keys) {
      await close({
        titan,
        key,
      })
      const { reason } = await removedCopy({
        titan,
        key,
      })
      const { id } = await titan.task({ key })
      const folder = fromCopy({ id })
      expect(reason).toContain(`files kept outside Git are in \`${folder}\`: \`.env\``)
      expect(readdirSync(folder).sort()).toEqual([
        '.env',
        '.scratch',
      ])
      expect(readdirSync(join(
        folder,
        '.scratch',
      ))).toEqual(['notes.md'])
      expect(readFileSync(
        join(
          folder,
          '.env',
        ),
        'utf8',
      )).toBe(`KEY=${key}`)
    }

    const pooled = copies.filter(existsSync)
    expect(pooled).toHaveLength(2)

    for (const copy of pooled) {
      expect(readdirSync(copy).sort()).toEqual([
        '.env.shared',
        '.git',
        '.scratch',
        'README.md',
        'node_modules',
      ])
    }
  },
)

test(
  'new files over the limit for Git move to the task\'s folder, and the save holds the others',
  async () => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
      project,
    } = await closeWithWork({
      titan,
      key: 'heavy',
      files: {
        'videos/tour.mp4': 'long video',
        'notes/plan.md': 'plan',
      },
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      command: 'du',
      script: `case "$*" in *'${copy}/videos'*) /usr/bin/du "$@" | sed 's#^[0-9]*\\(.*/videos\\)$#300000\\1#'; exit 0;; esac`,
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await cleanAfter({ hours: 0 })
    const { reason } = await removedCopy({
      titan,
      key: 'heavy',
    })
    const ref = `refs/othrys/discarded/${id}`
    expect(reason).toContain('files kept outside Git are in')
    expect(reason).toContain('`videos`')
    expect(git({
      cwd: project,
      args: [
        'ls-tree',
        '-r',
        '--name-only',
        ref,
      ],
    }).split('\n')
      .sort()).toEqual([
      '.gitignore',
      'README.md',
      'notes/plan.md',
      'src/done.ts',
      'src/new.ts',
    ])
    expect(readFileSync(
      join(
        fromCopy({ id }),
        'videos/tour.mp4',
      ),
      'utf8',
    )).toBe('long video')
    expect(existsSync(copy)).toBe(false)
  },
)

test(
  'the list still names the rest when a folder goes while it is made',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'vanishing',
    })
    write({
      root: folder,
      files: {
        'node_modules/pkg/index.js': 'code',
        'tool/node_modules/pkg/index.js': 'code',
      },
    })
    await close({
      titan,
      key: 'vanishing',
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      command: 'du',
      script: `rm -rf '${folder}/tool'`,
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    expect((await listed({
      titan,
      key: 'vanishing',
      root: folder,
    })).goes).toContain('node_modules')
  },
)

test(
  'a plain file beside the copies changes neither the list nor the cleanup',
  async () => {
    const titan = await othrys.titan()
    const copy = await startCopy({
      titan,
      key: 'beside-file',
    })
    const stray = join(
      dirname(copy),
      'audit.log',
    )
    writeFileSync(
      stray,
      'left here by hand',
    )
    write({
      root: copy,
      files: {
        '.gitignore': 'node_modules\n',
        'node_modules/pkg/index.js': 'code',
        'src/new.ts': 'unsaved',
      },
    })
    await closeKeepingCopy({
      titan,
      key: 'beside-file',
    })
    expect(await listed({
      titan,
      key: 'beside-file',
      root: copy,
    })).toEqual({
      goes: ['node_modules'],
      stays: {},
      whole: undefined,
    })

    await cleanAfter({ hours: 0 })
    await until({
      what: 'the packages of the copy to go',
      check: () => !existsSync(join(
        copy,
        'node_modules',
      )),
    })
    expect(existsSync(stray)).toBe(true)
  },
)

test(
  'a closed task\'s copy stays whole while a program runs in it, and while an open task works in it',
  async () => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
    } = await closeWithWork({
      titan,
      key: 'in-use',
    })
    const program = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.resume(); process.stdout.write('ready')",
      ],
      { cwd: copy },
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
    const wholeReason = async () => (await listed({
      titan,
      key: 'in-use',
      root: copy,
    })).whole
    const packages = join(
      copy,
      'node_modules/pkg/index.js',
    )
    expect(await wholeReason()).toBe('a running process uses its folder')
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to leave the copy',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toBe('skipped: a running process uses its folder')
    expect(existsSync(packages)).toBe(true)
    program.stdin.end()
    await closed

    await cleanAfter({ hours: 1000 })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Goes on in the old copy',
        '--key',
        'follower',
        '--folder',
        copy,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'follower',
      ],
    })
    await titan.agent({ cwd: copy })
    expect(await wholeReason()).toBe('another task uses its folder')
    expect(existsSync(packages)).toBe(true)
  },
)

test(
  'a copy Git refuses to save stays while the server runs, and goes after the next start once Git can save it',
  async () => {
    const titan = await othrys.titan()
    const {
      copy,
      id,
    } = await closeWithWork({
      titan,
      key: 'refused',
    })
    const skipped = ({ flag }: { flag: string }) => git({
      cwd: copy,
      args: [
        'update-index',
        flag,
        'README.md',
      ],
    })
    skipped({ flag: '--skip-worktree' })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to leave the copy',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('paths marked skip-worktree')
    skipped({ flag: '--no-skip-worktree' })
    await cleanAfter({ hours: HELD_BACK_HOURS })
    const other = await closeWithWork({
      titan,
      key: 'after-refused',
    })
    await cleanAfter({ hours: 0 })
    await removedCopy({
      titan,
      key: 'after-refused',
    })
    expect(existsSync(other.copy)).toBe(false)
    expect(existsSync(copy)).toBe(true)

    await othrys.restart({ restored: titan })
    await removedCopy({
      titan,
      key: 'refused',
    })
    expect(existsSync(copy)).toBe(false)
  },
)

test(
  'the list names what a left-out or already cleaned task still has under what stays, with the reason',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'marked',
    })
    const packages = { 'node_modules/pkg/index.js': 'code' }
    write({
      root: folder,
      files: packages,
    })
    await close({
      titan,
      key: 'marked',
    })
    const { doneAt } = (await titan.owner({
      args: [
        'task',
        'show',
        'marked',
        '--full',
      ],
    })).task
    const mark = join(
      folder,
      'cleaned.json',
    )
    const list = () => listed({
      titan,
      key: 'marked',
      root: folder,
    })
    writeFileSync(
      mark,
      JSON.stringify({
        doneAt,
        leftOut: true,
      }),
    )
    expect(await list()).toEqual({
      goes: [],
      stays: { node_modules: 'its task is marked as left out' },
      whole: undefined,
    })

    rmSync(mark)
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the task to be cleaned',
      check: () => existsSync(mark),
    })
    write({
      root: folder,
      files: packages,
    })
    expect(await list()).toEqual({
      goes: [],
      stays: { node_modules: 'already cleaned; looked at again once the task was opened and closed again' },
      whole: undefined,
    })
  },
)
