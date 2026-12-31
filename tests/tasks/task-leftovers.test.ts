// Runs for: apps/server/tasks, apps/server/projects
// Holds: the dry-run inventory and automatic saving of closed-task checkouts, generated folders, ignored files, linked results and phone releases; in-use and startup copy-check protection, snapshot readback, failure and restart recovery, kept-file links, and reporting unowned folders without deletion.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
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

// KEEP: the cleanup takes the closed tasks of every Titan one by one, and a restart deletes the Titans of tests that passed.
beforeEach(async () => {
  await cleanAfter({ hours: HELD_BACK_HOURS })
  await othrys.restart()
})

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

const runRestore = ({ text }: { text: string }) => {
  const command = /`(git .+?)`/.exec(text)![1]!
  execFileSync(
    '/bin/sh',
    [
      '-c',
      command,
    ],
    { stdio: 'ignore' },
  )

  return {
    command,
    folder: command.split(' ').at(-2)!,
  }
}

test(
  'the list names generated folders and the checkouts whose unique work will be saved, without deleting anything',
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
        'clones/changed',
        'clones/local',
        'clones/pushed',
        'clones/pushed/node_modules',
        'clones/secret',
        'clones/stashed',
        'clones/unpushed',
        'node_modules',
        'phone/android/app/build',
        'phone/android/app/build/dist',
        'phone/build',
        'phone/ios/build',
        'phone/web/build',
        'rust/target',
        'tools/env',
      ],
      stays: { phone: 'git cannot read its checkout' },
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
  'a temp folder saves linked files and unsaved checkouts entry by entry, ignores package references, and stays whole while a program has it as TMPDIR',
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
    git({
      cwd: temp,
      args: [
        'init',
        '-q',
        '--bare',
        'claude-501/bash-edit-diff/0-0-b6522b6bc7fd85bb',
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
        'baseline',
        'baseline/shop',
        'claude-501',
        'pictures',
        'report.html',
        'run.log',
        'scratch',
        'store',
      ],
      stays: { 'remote.git': 'it holds a git repository without a checkout' },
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
  'the cleanup saves checkouts even when their remotes changed or disappeared, and moves ignored files out of the copy',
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
    write({
      root: worktree,
      files: { 'worktree-only.txt': 'reflog-only work' },
    })
    git({
      cwd: worktree,
      args: [
        'add',
        '.',
      ],
    })
    git({
      cwd: worktree,
      args: [
        'commit',
        '-q',
        '-m',
        'Worktree history',
      ],
    })
    const worktreeCommit = git({
      cwd: worktree,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    git({
      cwd: worktree,
      args: [
        'reset',
        '--hard',
        'HEAD~1',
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
    const survivingRepositoryAlternates = join(
      titan.folder({ name: 'cleaned' }),
      '.git/objects/info/alternates',
    )
    mkdirSync(
      dirname(survivingRepositoryAlternates),
      { recursive: true },
    )
    writeFileSync(
      survivingRepositoryAlternates,
      `${join(
        remotes,
        'closed-pr.git',
        'objects',
      )}\n`,
    )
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
    expect(goes.map(({ path }) => path).sort()).toEqual([
      join(
        temp,
        'baseline',
      ),
      join(
        copy,
        'android/build',
      ),
      join(
        folder,
        'drafts',
      ),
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
    expect(goes.find(({ path }) => path === deletedThere)?.from).toContain('saves its files and work first')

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
    const saved = join(
      folder,
      'from-copy',
    )
    expect(readFileSync(
      join(
        saved,
        '.env',
      ),
      'utf8',
    )).toBe('KEY=1')
    expect(readFileSync(
      join(
        saved,
        'runtime/android/build/shop.aab',
      ),
      'utf8',
    )).toBe('store package')
    expect(existsSync(join(
      copy,
      'node_modules',
    ))).toBe(false)
    expect(existsSync(join(
      folder,
      'node_modules',
    ))).toBe(false)
    expect(existsSync(join(
      temp,
      'go',
    ))).toBe(false)
    expect(git({
      cwd: join(
        saved,
        'runtime/drafts',
      ),
      args: [
        'show',
        `refs/othrys/discarded/${id}:after.png`,
      ],
    })).toBe('new picture')
    expect(git({
      cwd: join(
        saved,
        'temp/baseline',
      ),
      args: [
        'show',
        `refs/othrys/discarded/${id}:fix.ts`,
      ],
    })).toBe('unsaved')
    expect(git({
      cwd: join(
        saved,
        'runtime/closed-pr',
      ),
      args: [
        'show',
        'HEAD:before.png',
      ],
    })).toBe('picture')
    expect(git({
      cwd: join(
        saved,
        'temp/silent',
      ),
      args: [
        'show',
        'HEAD:before.png',
      ],
    })).toBe('picture')
    const line = await until({
      what: 'the cleanup to be logged',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toBe('cleaned')
    const commonProject = titan.folder({ name: 'cleaned' })
    git({
      cwd: commonProject,
      args: [
        'reflog',
        'expire',
        '--expire=now',
        '--expire-unreachable=now',
        '--all',
      ],
    })
    git({
      cwd: commonProject,
      args: [
        'gc',
        '--prune=now',
      ],
    })
    expect(git({
      cwd: commonProject,
      args: [
        'show',
        `${worktreeCommit}:worktree-only.txt`,
      ],
    })).toBe('reflog-only work')
    const worktreeRestore = runRestore({
      text: readFileSync(
        join(
          saved,
          'temp/side.restore.md',
        ),
        'utf8',
      ),
    })
    expect(worktreeRestore.command).not.toContain('/.git-saved-')
    expect(existsSync(join(
      worktreeRestore.folder,
      'README.md',
    ))).toBe(true)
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
  command?: 'git' | 'du' | 'rm' | 'find'
  script: string
}) => {
  const bin = titan.folder({ name: `${command}-bin` })
  writeFileSync(
    join(
      bin,
      command,
    ),
    `#!/bin/sh\n${script}\nexec ${command === 'rm' ? '/bin/rm' : `/usr/bin/${command}`} "$@"\n`,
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

    const restored = runRestore({ text: reason }).folder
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
    laterFileStays: true,
  },
  {
    when: 'has a save that cannot be read back',
    key: 'unreadable',
    script: () => 'case "$*" in *update-ref*) exit 0;; esac',
    reason: 'its saved work could not be read back from',
    laterFileStays: false,
  },
])(
  'a copy that $when stays where it was, with all its files',
  async ({
    key,
    script,
    reason,
    laterFileStays,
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
    ))).toBe(laterFileStays)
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
          OTHRYS_CRASH_COPY: copy,
          PATH: pathWith({
            titan,
            script: `case "$*" in *"$OTHRYS_CRASH_COPY"*) ${script};; esac`,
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

test(
  'finished tasks save unique checkout work and linked results before removing disposable files',
  async () => {
    const titan = await othrys.titan()
    const {
      folder,
      temp,
    } = await saveTask({
      titan,
      key: 'save-leftovers',
    })
    const { id } = await titan.task({ key: 'save-leftovers' })
    const checkout = join(
      folder,
      'local-work',
    )
    pushedClone({ path: checkout })
    write({
      root: checkout,
      files: { 'before.png': 'stashed picture' },
    })
    git({
      cwd: checkout,
      args: [
        'stash',
        'push',
        '-q',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Local work',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'tag',
        'local-tag',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'branch',
        'local-branch',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Reflog work',
      ],
    })
    const reflogCommit = git({
      cwd: checkout,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'reset',
        '--hard',
        'HEAD~1',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'remote',
        'remove',
        'origin',
      ],
    })
    write({
      root: checkout,
      files: {
        '.gitignore': 'node_modules\nbuild\n.env\n.deslop\nsaved-work.md\n',
        'before.png': 'staged picture',
      },
    })
    git({
      cwd: checkout,
      args: [
        'add',
        '.',
      ],
    })
    write({
      root: checkout,
      files: {
        'before.png': 'working picture',
        'new.txt': 'new work',
        '.env': 'private settings',
        'saved-work.md': 'unique owner notes',
        '.deslop/runs/one/agent-0.log': 'review evidence',
        '.deslop/tools/node_modules/pkg/index.js': 'installed',
        'node_modules/pkg/index.js': 'installed',
        'build/index.js': 'compiled',
        'build/mapping.txt': 'release symbols',
        'build/shop.aab': 'store package',
        'build/Shop.ipa': 'store package',
        'build/screenshots/home.png': 'screen capture',
      },
    })
    const unreadable = join(
      temp,
      'unreadable',
    )
    write({
      root: unreadable,
      files: {
        '.git/HEAD': 'invalid',
        'node_modules/pkg/index.js': 'installed',
        'node_modules/pkg/report.txt': 'linked package result',
        'node_modules/.pnpm/linked-pkg/report.txt': 'pnpm linked result',
        'node_modules/.pnpm/linked-pkg/index.js': 'dependency code',
        'node_modules/pkg/vendor.log': 'dependency fixture',
        'node_modules/pkg/screenshot-fixture/sample.txt': 'dependency fixture',
        'node_modules/shared-assets/index.js': 'dependency fixture',
        'node_modules/pkg/release.aab': 'package release',
      },
    })
    symlinkSync(
      '.pnpm/linked-pkg',
      join(
        unreadable,
        'node_modules/linked-pkg',
      ),
    )
    symlinkSync(
      '../shared-assets',
      join(
        unreadable,
        'node_modules/pkg/screenshots',
      ),
    )
    write({
      root: temp,
      files: {
        'linked/report.html': 'linked report',
        'reports/source.html': 'linked through symlink',
        'linked/node_modules/pkg/index.js': 'installed',
      },
    })
    symlinkSync(
      '../reports/source.html',
      join(
        temp,
        'linked/alias.html',
      ),
    )
    write({
      root: process.env.OTHRYS_HOME!,
      files: {
        'documents/keep-leftovers.md': `[Report](${temp}/linked/report.html)\n[Picture](${checkout}/before.png)\n[Source](${temp}/reports/source.html)\n[Package result](${unreadable}/node_modules/pkg/report.txt)\n[Pnpm result](${unreadable}/node_modules/linked-pkg/report.txt)\n`,
      },
    })
    await close({
      titan,
      key: 'save-leftovers',
    })
    const preview = await titan.owner({
      args: [
        'clean',
        '--task',
        'save-leftovers',
      ],
    })
    expect(preview.goes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: checkout,
        from: expect.stringContaining('saves'),
        saves: join(
          folder,
          'from-copy/runtime',
        ),
      }),
      expect.objectContaining({
        path: join(
          unreadable,
          'node_modules',
        ),
      }),
    ]))
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe('new work')
    await cleanAfter({ hours: 0 })
    await until({
      what: 'unique work to be saved',
      check: () => existsSync(join(
        folder,
        'cleaned.json',
      )),
    })
    const saved = readlinkSync(checkout)
    const ref = `refs/othrys/discarded/${id}`
    expect(readFileSync(
      join(
        saved,
        'saved-work.md',
      ),
      'utf8',
    )).toBe('unique owner notes')
    expect(git({
      cwd: saved,
      args: [
        'show',
        'refs/stash:before.png',
      ],
    })).toBe('stashed picture')
    expect(git({
      cwd: saved,
      args: [
        'log',
        '-1',
        '--format=%s',
        'local-branch',
      ],
    })).toBe('Local work')
    expect(git({
      cwd: saved,
      args: [
        'log',
        '-1',
        '--format=%s',
        'local-tag',
      ],
    })).toBe('Local work')
    expect(git({
      cwd: saved,
      args: [
        'log',
        '-1',
        '--format=%s',
        reflogCommit,
      ],
    })).toBe('Reflog work')
    const restore = runRestore({
      text: readFileSync(
        `${saved}.restore.md`,
        'utf8',
      ),
    })
    expect(readFileSync(
      join(
        restore.folder,
        'new.txt',
      ),
      'utf8',
    )).toBe('new work')
    expect(git({
      cwd: saved,
      args: [
        'show',
        `${ref}:new.txt`,
      ],
    })).toBe('new work')
    expect(git({
      cwd: saved,
      args: [
        'show',
        `${ref}:before.png`,
      ],
    })).toBe('working picture')
    expect(git({
      cwd: saved,
      args: [
        'show',
        `${ref}~1:before.png`,
      ],
    })).toBe('staged picture')
    expect(readFileSync(
      join(
        saved,
        '.env',
      ),
      'utf8',
    )).toBe('private settings')
    expect(readFileSync(
      join(
        saved,
        '.deslop/runs/one/agent-0.log',
      ),
      'utf8',
    )).toBe('review evidence')
    expect(readFileSync(
      join(
        saved,
        'build/mapping.txt',
      ),
      'utf8',
    )).toBe('release symbols')
    expect(readFileSync(
      join(
        checkout,
        'before.png',
      ),
      'utf8',
    )).toBe('working picture')
    expect(readFileSync(
      join(
        temp,
        'linked/report.html',
      ),
      'utf8',
    )).toBe('linked report')
    expect(readFileSync(
      join(
        temp,
        'linked/alias.html',
      ),
      'utf8',
    )).toBe('linked through symlink')
    const linksFolder = join(
      folder,
      'cleanup-links',
    )
    const recordedLinks = readdirSync(linksFolder).flatMap(name => JSON.parse(readFileSync(
      join(
        linksFolder,
        name,
      ),
      'utf8',
    )) as { target: string }[])
    expect(recordedLinks.map(({ target }) => target)).toContain('../reports/source.html')
    expect(existsSync(join(
      checkout,
      'node_modules',
    ))).toBe(false)
    expect(existsSync(join(
      saved,
      '.deslop/tools/node_modules',
    ))).toBe(false)
    expect(readFileSync(
      join(
        saved,
        'build/shop.aab',
      ),
      'utf8',
    )).toBe('store package')
    expect(readFileSync(
      join(
        saved,
        'build/Shop.ipa',
      ),
      'utf8',
    )).toBe('store package')
    expect(existsSync(join(
      saved,
      'build/index.js',
    ))).toBe(false)
    expect(existsSync(join(
      temp,
      'linked/node_modules',
    ))).toBe(false)
    expect(existsSync(join(
      unreadable,
      'node_modules/pkg/index.js',
    ))).toBe(false)
    expect(existsSync(join(
      unreadable,
      '.git/HEAD',
    ))).toBe(true)
    expect(readFileSync(
      join(
        unreadable,
        'node_modules/pkg/report.txt',
      ),
      'utf8',
    )).toBe('linked package result')
    expect(readFileSync(
      join(
        unreadable,
        'node_modules/linked-pkg/report.txt',
      ),
      'utf8',
    )).toBe('pnpm linked result')
    expect(existsSync(join(
      unreadable,
      'node_modules/.pnpm',
    ))).toBe(false)
    expect(existsSync(join(
      unreadable,
      'node_modules/linked-pkg/index.js',
    ))).toBe(false)
    expect(readFileSync(
      join(
        unreadable,
        'node_modules/pkg/release.aab',
      ),
      'utf8',
    )).toBe('package release')
    expect(existsSync(join(
      unreadable,
      'node_modules/pkg/vendor.log',
    ))).toBe(false)
    expect(existsSync(join(
      unreadable,
      'node_modules/pkg/screenshot-fixture',
    ))).toBe(false)
    expect(existsSync(join(
      unreadable,
      'node_modules/pkg/screenshots',
    ))).toBe(false)
    expect((await cleanupLines({ task: id })).at(-1).status).toContain('git cannot read')

    const keptTemp = join(
      folder,
      'from-copy/temp',
    )
    const recordCount = () => readdirSync(linksFolder).flatMap(name => JSON.parse(readFileSync(
      join(
        linksFolder,
        name,
      ),
      'utf8',
    )) as unknown[]).length
    const afterFirstPass = () => ({
      keptEntries: readdirSync(keptTemp).sort(),
      linked: readlinkSync(join(
        temp,
        'linked',
      )),
      reports: readlinkSync(join(
        temp,
        'reports',
      )),
      recordFiles: readdirSync(linksFolder).sort(),
      records: recordCount(),
    })
    const first = afterFirstPass()
    expect(first.records).toBeGreaterThan(0)

    await cleanAfter({ hours: HELD_BACK_HOURS })
    await reopen({
      titan,
      key: 'save-leftovers',
    })
    await close({
      titan,
      key: 'save-leftovers',
    })
    const linesBefore = (await cleanupLines({ task: id })).length
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the revisit of the saved temp links',
      check: async () => (await cleanupLines({ task: id })).length > linesBefore,
    })
    expect(afterFirstPass()).toEqual(first)
    expect(readFileSync(
      join(
        temp,
        'linked/report.html',
      ),
      'utf8',
    )).toBe('linked report')
  },
)

test(
  'unowned copy and runtime folders are reported without deletion',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'owned-folder',
    })
    const ownedCopy = await startCopy({
      titan,
      key: 'owned-copy',
    })
    const home = process.env.OTHRYS_HOME!
    onTestFinished(() => {
      rmSync(
        join(
          home,
          'copies/unowned-result',
        ),
        {
          recursive: true,
          force: true,
        },
      )
      rmSync(
        join(
          home,
          'runtime/tasks/unowned-task',
        ),
        {
          recursive: true,
          force: true,
        },
      )
    })
    write({
      root: home,
      files: {
        'copies/unowned-result/only.txt': 'unowned',
        'runtime/tasks/unowned-task/only.txt': 'unowned task',
      },
    })
    write({
      root: folder,
      files: { 'node_modules/pkg/index.js': 'installed' },
    })
    await close({
      titan,
      key: 'owned-folder',
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the owned task to finish its cleanup',
      check: () => existsSync(join(
        folder,
        'cleaned.json',
      )),
    })
    expect(existsSync(join(
      folder,
      'node_modules',
    ))).toBe(false)
    const all = await titan.owner({ args: ['clean'] })
    expect(all.stays).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: join(
          process.env.OTHRYS_HOME!,
          'runtime/tasks/unowned-task',
        ),
        reason: expect.stringContaining('no task'),
      }),
      expect.objectContaining({
        path: join(
          process.env.OTHRYS_HOME!,
          'copies/unowned-result',
        ),
        reason: expect.stringContaining('no task'),
      }),
    ]))
    const unownedPaths = all.stays.filter((entry: { kind: string }) => entry.kind === 'unowned folder').map((entry: { path: string }) => entry.path)
    expect(unownedPaths).not.toContain(folder)
    expect(unownedPaths.map((path: string) => basename(path))).not.toContain(basename(ownedCopy))
    expect(readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'copies/unowned-result/only.txt',
      ),
      'utf8',
    )).toBe('unowned')
    expect(readFileSync(
      join(
        home,
        'runtime/tasks/unowned-task/only.txt',
      ),
      'utf8',
    )).toBe('unowned task')
  },
)

test.each([
  {
    when: 'its files change after the snapshot',
    expected: 'later\n',
    savedStays: false,
    script: 'case "$2:$*" in *.checking:*update-ref*) echo later > "$2/new.txt";; esac',
  },
  {
    when: 'its saved objects cannot be read',
    expected: 'new work',
    savedStays: false,
    script: 'case "$*" in *fsck*) exit 1;; esac',
  },
  {
    when: 'a write arrives while saved objects are checked',
    expected: 'later\n',
    savedStays: false,
    script: 'case "$*" in *fsck*) source=$(node -p \'JSON.parse(require("fs").readFileSync(process.env.OTHRYS_HOME + "/runtime/cleanup-move.json")).checking\'); echo later > "$source/new.txt";; esac',
  },
  {
    when: 'Git refs change after snapshot readback',
    expected: 'new work',
    savedStays: false,
    script: 'case "$*" in *fsck*) source=$(node -p \'JSON.parse(require("fs").readFileSync(process.env.OTHRYS_HOME + "/runtime/cleanup-move.json")).checking\'); /usr/bin/git -C "$source" update-ref refs/heads/late HEAD;; esac',
  },
])(
  'a standalone checkout stays with its unique files when $when',
  async ({
    script,
    expected,
    savedStays,
  }) => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'save-refused',
    })
    const { id } = await titan.task({ key: 'save-refused' })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'new work',
        '.env': 'unique ignored file',
      },
    })
    await close({
      titan,
      key: 'save-refused',
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      script,
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the save to be refused',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(readFileSync(
      join(
        checkout,
        '.env',
      ),
      'utf8',
    )).toBe('unique ignored file')
    expect(existsSync(join(
      checkout,
      '.git/HEAD',
    ))).toBe(true)
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe(expected)

    expect(existsSync(join(
      fromCopy({ id }),
      'runtime/work',
    ))).toBe(savedStays)

    expect(existsSync(join(
      folder,
      'cleaned.json',
    ))).toBe(false)
  },
)

test(
  'a refused cleanup keeps an older ignored file when the original changes after it was saved',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'ignored-write',
    })
    const { id } = await titan.task({ key: 'ignored-write' })
    const checkout = join(
      folder,
      'work',
    )
    const saved = join(
      fromCopy({ id }),
      'runtime/work',
    )
    pushedClone({
      path: checkout,
      files: { '.env': 'old settings' },
    })
    await close({
      titan,
      key: 'ignored-write',
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      command: 'find',
      script: `case "$1" in *.checking) if [ -f "${saved}/.env" ]; then echo 'new settings' > "$1/.env"; fi;; esac`,
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to refuse a changed ignored file',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('it changed while its work was saved')
    expect(readFileSync(
      join(
        checkout,
        '.env',
      ),
      'utf8',
    )).toBe('new settings\n')
    expect(readFileSync(
      join(
        saved,
        '.env',
      ),
      'utf8',
    )).toBe('old settings')
    expect(existsSync(join(
      folder,
      'cleaned.json',
    ))).toBe(false)
  },
)

test.each([
  {
    when: 'an unchanged linked file leaves no archive',
    key: 'link-unchanged',
    change: ':',
    linkedText: 'shared settings',
    savedSettings: undefined,
    records: [],
  },
  {
    when: 'contents written through the link keep the archive',
    key: 'link-changed',
    change: 'echo \'changed settings\' > "$1/.env"',
    linkedText: 'changed settings\n',
    savedSettings: 'shared settings',
    records: [
      {
        path: 'runtime/work/.env',
        target: '../linked-settings.txt',
      },
    ],
  },
])(
  'a refused save of an ignored file link: $when',
  async ({
    key,
    change,
    linkedText,
    savedSettings,
    records,
  }) => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    const checkout = join(
      folder,
      'work',
    )
    const saved = join(
      fromCopy({ id }),
      'runtime/work',
    )
    pushedClone({ path: checkout })
    write({
      root: folder,
      files: { 'linked-settings.txt': 'shared settings' },
    })
    symlinkSync(
      '../linked-settings.txt',
      join(
        checkout,
        '.env',
      ),
    )
    await close({
      titan,
      key,
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      command: 'find',
      script: `case "$1" in *.checking) if [ -f "${saved}/.env" ]; then ${change}; touch "$1/before.png"; fi;; esac`,
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to refuse a source that changed after its link was saved',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    const linksFolder = join(
      folder,
      'cleanup-links',
    )
    const recordNames = existsSync(linksFolder) ? readdirSync(linksFolder) : []
    const recorded = recordNames.flatMap(name => JSON.parse(readFileSync(
      join(
        linksFolder,
        name,
      ),
      'utf8',
    )) as {
      path: string
      target: string
    }[])
    expect(line.status).toContain('it changed while its work was saved')
    expect(readlinkSync(join(
      checkout,
      '.env',
    ))).toBe('../linked-settings.txt')
    expect(readFileSync(
      join(
        checkout,
        '.env',
      ),
      'utf8',
    )).toBe(linkedText)
    expect(readFileSync(
      join(
        folder,
        'linked-settings.txt',
      ),
      'utf8',
    )).toBe(linkedText)
    expect(existsSync(join(
      saved,
      '.env',
    )) ? readFileSync(
        join(
          saved,
          '.env',
        ),
        'utf8',
      ) : undefined).toBe(savedSettings)
    expect(recorded.map(({
      path: kept,
      target,
    }) => ({
      path: kept.split('from-copy/').at(-1),
      target,
    }))).toEqual(records)
    expect(existsSync(join(
      folder,
      'cleaned.json',
    ))).toBe(false)
  },
)

test.each([
  {
    when: 'while checking the snapshot',
    command: 'git' as const,
    script: 'case "$*" in *fsck*) kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac',
  },
  {
    when: 'before deleting the saved checkout',
    command: 'rm' as const,
    script: 'case "$*" in *.removing*) kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac',
  },
  {
    when: 'after deleting the saved checkout',
    command: 'rm' as const,
    script: 'case "$*" in *.removing*) /bin/rm "$@"; kill -9 "$OTHRYS_HANDOFF_CRASH_PID"; exit 1;; esac',
  },
])(
  'a standalone snapshot survives a server killed $when',
  async ({
    command,
    script,
  }) => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'standalone-crash',
    })
    const { id } = await titan.task({ key: 'standalone-crash' })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        '.env': 'unique settings',
      },
    })
    write({
      root: process.env.OTHRYS_HOME!,
      files: { 'documents/crash-link.md': `[Result](${checkout}/new.txt)\n` },
    })
    await close({
      titan,
      key: 'standalone-crash',
    })
    await othrys.stop()
    onTestFinished(() => othrys.restart())
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    const child = spawn(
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
            command,
            script,
          }),
        },
        stdio: 'ignore',
      },
    )
    const exited = once(
      child,
      'exit',
    )
    onTestFinished(async () => {
      child.kill('SIGKILL')
      await exited
    })
    await until({
      what: 'the standalone save to be interrupted',
      check: () => child.signalCode ?? undefined,
    })
    expect(child.signalCode).toBe('SIGKILL')
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = HELD_BACK_HOURS
      },
    })
    await othrys.restart({ restored: titan })
    expect(readFileSync(
      join(
        checkout,
        '.env',
      ),
      'utf8',
    )).toBe('unique settings')
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the interrupted save to finish',
      check: () => existsSync(join(
        folder,
        'cleaned.json',
      )),
    })
    expect(readFileSync(
      join(
        checkout,
        '.env',
      ),
      'utf8',
    )).toBe('unique settings')
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe('unique work')
    const saved = readlinkSync(checkout)
    expect(git({
      cwd: saved,
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('unique work')
  },
)

test(
  'nested repositories in packages and oversized new files in build folders survive cleanup',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'nested-large',
    })
    const { id } = await titan.task({ key: 'nested-large' })
    const checkout = join(
      folder,
      'work',
    )
    const inner = join(
      checkout,
      'node_modules/nested',
    )
    pushedClone({
      path: checkout,
      files: {
        'build/tour.mp4': 'unique video',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    pushedClone({
      path: inner,
      files: { 'new.txt': 'nested unique work' },
    })
    pushedClone({
      path: join(
        checkout,
        'node_modules/outer/node_modules/deep',
      ),
      files: { 'new.txt': 'deep unique work' },
    })
    const direct = join(
      folder,
      'node_modules',
    )
    pushedClone({
      path: direct,
      files: {
        'unique.txt': 'repository named node_modules',
        'deps/node_modules/pkg/index.js': 'installed',
      },
    })
    await close({
      titan,
      key: 'nested-large',
    })
    const path = process.env.PATH
    process.env.PATH = pathWith({
      titan,
      command: 'du',
      script: 'case "$*" in */build*) /usr/bin/du "$@" | sed \'s#^[0-9]*\\(.*/build\\)$#300000\\1#\'; exit 0;; esac',
    })
    onTestFinished(() => {
      process.env.PATH = path
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'nested and oversized work to be saved',
      check: () => existsSync(join(
        folder,
        'cleaned.json',
      )),
    })
    const saved = readlinkSync(checkout)
    const directSaved = readlinkSync(direct)
    expect(git({
      cwd: directSaved,
      args: [
        'show',
        `refs/othrys/discarded/${id}:unique.txt`,
      ],
    })).toBe('repository named node_modules')
    expect(existsSync(join(
      directSaved,
      'deps/node_modules',
    ))).toBe(false)

    expect(readFileSync(
      join(
        saved,
        'build/tour.mp4',
      ),
      'utf8',
    )).toBe('unique video')
    expect(existsSync(join(
      checkout,
      'node_modules/pkg/index.js',
    ))).toBe(false)
    expect(git({
      cwd: join(
        folder,
        'from-copy/runtime/work/node_modules/nested',
      ),
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('nested unique work')
    expect(git({
      cwd: join(
        folder,
        'from-copy/runtime/work/node_modules/outer/node_modules/deep',
      ),
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('deep unique work')
  },
)

test.each([
  {
    marker: '.gitmodules',
    content: '[submodule "source"]\n',
    reason: 'it has submodules',
  },
  {
    marker: '.git/objects/info/alternates',
    content: `${remotes}/guarded.git/objects\n`,
    reason: 'its Git objects depend on another folder',
  },
])(
  'a standalone checkout with $marker stays while its installed packages go',
  async ({
    marker,
    content,
    reason,
  }) => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'guarded-checkout',
    })
    const { id } = await titan.task({ key: 'guarded-checkout' })
    const checkout = join(
      folder,
      'guarded',
    )
    pushedClone({
      path: checkout,
      files: {
        [marker]: content,
        'unique.txt': 'keep this work',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    await close({
      titan,
      key: 'guarded-checkout',
    })
    expect((await listed({
      titan,
      key: 'guarded-checkout',
      root: folder,
    })).stays.guarded).toBe(reason)
    await cleanAfter({ hours: 0 })
    await until({
      what: 'guarded checkout packages to go',
      check: () => existsSync(join(
        folder,
        'cleaned.json',
      )),
    })
    expect(readFileSync(
      join(
        checkout,
        'unique.txt',
      ),
      'utf8',
    )).toBe('keep this work')
    expect(existsSync(join(
      checkout,
      'node_modules',
    ))).toBe(false)
    expect((await cleanupLines({ task: id })).at(-1).status).toContain(reason)
  },
)

test(
  'a dangling ignored link keeps a standalone checkout and reports why',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'dangling-result',
    })
    const { id } = await titan.task({ key: 'dangling-result' })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: { 'new.txt': 'unique work' },
    })
    symlinkSync(
      'missing-settings',
      join(
        checkout,
        '.env',
      ),
    )
    await close({
      titan,
      key: 'dangling-result',
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the dangling result to be refused',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('does not lead to a regular file')
    expect(readlinkSync(join(
      checkout,
      '.env',
    ))).toBe('missing-settings')
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe('unique work')
    expect(existsSync(join(
      folder,
      'cleaned.json',
    ))).toBe(false)
  },
)

test(
  'a checkout stays whole while a checkout inside it cannot be saved',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'held-child',
    })
    const { id } = await titan.task({ key: 'held-child' })
    const outer = join(
      folder,
      'outer',
    )
    const inner = join(
      outer,
      'inner',
    )
    pushedClone({
      path: outer,
      files: {
        '.git/info/exclude': 'inner\n',
        'outer.txt': 'outer work',
      },
    })
    pushedClone({
      path: inner,
      files: {
        '.gitmodules': '[submodule "source"]\n',
        'inner.txt': 'inner work',
      },
    })
    await close({
      titan,
      key: 'held-child',
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to leave both checkouts',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('outer/inner: it has submodules')
    expect(line.status).toContain('outer: it holds a folder that could not be saved')

    for (const file of [
      'outer.txt',
      'inner/inner.txt',
    ]) {
      expect(existsSync(join(
        outer,
        file,
      ))).toBe(true)
    }

    expect(lstatSync(outer).isSymbolicLink()).toBe(false)
  },
)

const cleanedMark = ({ folder }: { folder: string }) => existsSync(join(
  folder,
  'cleaned.json',
))

test(
  'an abandoned Git socket and FIFOs hold no work, so their checkout is still saved and removed',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'ipc-entries',
    })
    const { id } = await titan.task({ key: 'ipc-entries' })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        '.env': 'unique settings',
        'cache-data/data.txt': 'ignored data',
        '.git/info/exclude': 'cache-data\n',
      },
    })
    // KEEP: the child exits at once and leaves its socket file behind, as a stopped Git file-system monitor does; a relative name keeps the path short enough to bind.
    execFileSync(
      process.execPath,
      [
        '--eval',
        "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))",
        'fsmonitor--daemon.ipc',
      ],
      {
        cwd: join(
          checkout,
          '.git',
        ),
        stdio: 'ignore',
      },
    )
    const pipes = [
      'events.pipe',
      'cache-data/events.pipe',
    ]

    for (const pipe of pipes) {
      execFileSync(
        'mkfifo',
        [
          join(
            checkout,
            pipe,
          ),
        ],
        { stdio: 'ignore' },
      )
      expect(lstatSync(join(
        checkout,
        pipe,
      )).isFIFO()).toBe(true)
    }

    expect(lstatSync(join(
      checkout,
      '.git/fsmonitor--daemon.ipc',
    )).isSocket()).toBe(true)
    await close({
      titan,
      key: 'ipc-entries',
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the checkout with socket and FIFOs to be cleaned',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toMatch(/^cleaned/)
    expect(cleanedMark({ folder })).toBe(true)

    const saved = readlinkSync(checkout)

    for (const [
      file,
      text,
    ] of [
        [
          '.env',
          'unique settings',
        ],
        [
          'cache-data/data.txt',
          'ignored data',
        ],
      ]) {
      expect(readFileSync(
        join(
          saved,
          file!,
        ),
        'utf8',
      )).toBe(text)
    }

    for (const ipc of [
      '.git/fsmonitor--daemon.ipc',
      ...pipes,
    ]) {
      expect(lstatSync(
        join(
          saved,
          ipc,
        ),
        { throwIfNoEntry: false },
      )).toBeUndefined()
    }

    expect(git({
      cwd: saved,
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('unique work')
    git({
      cwd: saved,
      args: [
        'fsck',
        '--full',
      ],
    })
  },
)

test(
  'a submodule checkout stays with its parent, keeps its unique edits, and loses its installed packages',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'submodule-child',
    })
    const { id } = await titan.task({ key: 'submodule-child' })
    const donor = titan.folder({ name: 'submodule-donor' })
    write({
      root: donor,
      files: {
        '.gitignore': 'node_modules\n',
        'donor.txt': 'donor',
      },
    })

    for (const args of [
      [
        'init',
        '-q',
        '-b',
        'main',
      ],
      [
        'add',
        '.',
      ],
      [
        'commit',
        '-q',
        '-m',
        'donor',
      ],
    ]) {
      git({
        cwd: donor,
        args,
      })
    }

    const parent = join(
      folder,
      'parent',
    )
    const submodule = join(
      parent,
      'deps/donor',
    )
    pushedClone({
      path: parent,
      files: {
        'unique-parent.txt': 'parent work',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    // KEEP: Git refuses local-path submodules unless the file protocol is allowed, so only this command allows it.
    git({
      cwd: parent,
      args: [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '-q',
        donor,
        'deps/donor',
      ],
    })
    git({
      cwd: parent,
      args: [
        'commit',
        '-q',
        '-m',
        'add donor',
      ],
    })
    write({
      root: submodule,
      files: {
        'donor.txt': 'edited',
        'edit.txt': 'submodule work',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    await close({
      titan,
      key: 'submodule-child',
    })
    expect(await listed({
      titan,
      key: 'submodule-child',
      root: folder,
    })).toEqual({
      goes: [
        'parent/deps/donor/node_modules',
        'parent/node_modules',
      ],
      stays: {
        parent: 'it has submodules',
        'parent/deps/donor': 'it has submodules',
      },
      whole: undefined,
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the parent and its submodule to be looked at',
      check: () => cleanedMark({ folder }),
    })
    const line = (await cleanupLines({ task: id })).at(-1)
    expect(line.status).toContain('parent/deps/donor: it has submodules')

    for (const path of [
      parent,
      submodule,
    ]) {
      expect(lstatSync(path).isSymbolicLink()).toBe(false)
      expect(git({
        cwd: path,
        args: [
          'rev-parse',
          '--is-inside-work-tree',
        ],
      })).toBe('true')
    }

    expect(lstatSync(join(
      submodule,
      '.git',
    )).isFile()).toBe(true)
    expect(git({
      cwd: parent,
      args: [
        'submodule',
        'status',
      ],
    })).toContain('deps/donor')

    const status = git({
      cwd: submodule,
      args: [
        'status',
        '--porcelain',
      ],
    })
    expect(status).toContain('donor.txt')
    expect(status).toContain('edit.txt')
    expect(readFileSync(
      join(
        submodule,
        'donor.txt',
      ),
      'utf8',
    )).toBe('edited')
    expect(readFileSync(
      join(
        submodule,
        'edit.txt',
      ),
      'utf8',
    )).toBe('submodule work')
    expect(readFileSync(
      join(
        parent,
        'unique-parent.txt',
      ),
      'utf8',
    )).toBe('parent work')

    for (const packages of [
      join(
        parent,
        'node_modules',
      ),
      join(
        submodule,
        'node_modules',
      ),
    ]) {
      expect(existsSync(packages)).toBe(false)
    }
  },
)

test(
  'a worktree in the task folder is saved, removed and restored, and its reflog-only commit survives Git garbage collection',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'runtime-worktree',
    })
    const { id } = await titan.task({ key: 'runtime-worktree' })
    const origin = titan.folder({ name: 'worktree-origin' })
    write({
      root: origin,
      files: {
        'README.md': 'origin',
        '.gitignore': '.env\n',
      },
    })

    for (const args of [
      [
        'init',
        '-q',
        '-b',
        'main',
      ],
      [
        'add',
        '.',
      ],
      [
        'commit',
        '-q',
        '-m',
        'origin',
      ],
    ]) {
      git({
        cwd: origin,
        args,
      })
    }

    const worktree = join(
      folder,
      'side',
    )
    git({
      cwd: origin,
      args: [
        'worktree',
        'add',
        '-q',
        '-b',
        'side-work',
        worktree,
      ],
    })
    write({
      root: worktree,
      files: { 'reflog-only.txt': 'reflog-only work' },
    })
    git({
      cwd: worktree,
      args: [
        'add',
        '.',
      ],
    })
    git({
      cwd: worktree,
      args: [
        'commit',
        '-q',
        '-m',
        'Worktree history',
      ],
    })
    const reflogCommit = git({
      cwd: worktree,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    git({
      cwd: worktree,
      args: [
        'reset',
        '--hard',
        'HEAD~1',
      ],
    })
    write({
      root: worktree,
      files: {
        'new.txt': 'uncommitted work',
        '.env': 'private settings',
      },
    })
    await close({
      titan,
      key: 'runtime-worktree',
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the runtime worktree to be saved',
      check: () => cleanedMark({ folder }),
    })
    expect((await cleanupLines({ task: id })).at(-1).status).toMatch(/^cleaned/)

    const saved = readlinkSync(worktree)
    expect(readFileSync(
      join(
        saved,
        '.env',
      ),
      'utf8',
    )).toBe('private settings')
    expect(existsSync(`${saved}.worktree-git`)).toBe(true)
    expect(git({
      cwd: origin,
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('uncommitted work')
    git({
      cwd: origin,
      args: [
        'reflog',
        'expire',
        '--expire=now',
        '--expire-unreachable=now',
        '--all',
      ],
    })
    git({
      cwd: origin,
      args: [
        'gc',
        '--prune=now',
      ],
    })
    expect(git({
      cwd: origin,
      args: [
        'show',
        `${reflogCommit}:reflog-only.txt`,
      ],
    })).toBe('reflog-only work')

    const restore = runRestore({
      text: readFileSync(
        `${saved}.restore.md`,
        'utf8',
      ),
    })
    expect(restore.command).not.toContain('/.git-saved-')
    expect(readFileSync(
      join(
        restore.folder,
        'new.txt',
      ),
      'utf8',
    )).toBe('uncommitted work')

    const listedTrees = git({
      cwd: origin,
      args: [
        'worktree',
        'list',
      ],
    })
    expect(listedTrees).not.toContain(worktree)
    expect(listedTrees).not.toContain(join(
      realpathSync(folder),
      'side',
    ))
  },
)

test(
  'a task below a linked runtime parent saves a repository nested in an ignored folder',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'linked-runtime',
    })
    const { id } = await titan.task({ key: 'linked-runtime' })
    const runtimeParent = dirname(folder)
    const moved = titan.folder({ name: 'moved-runtime-parent' })
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        mkdirSync(
          runtimeParent,
          { recursive: true },
        )
        renameSync(
          runtimeParent,
          moved,
        )
        symlinkSync(
          moved,
          runtimeParent,
          'dir',
        )
      },
    })
    onTestFinished(() => othrys.restart({
      whileStopped: () => {
        unlinkSync(runtimeParent)
        renameSync(
          moved,
          runtimeParent,
        )
      },
    }))
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: { '.git/info/exclude': 'vendor\n' },
    })
    pushedClone({
      path: join(
        checkout,
        'vendor/inner',
      ),
      files: { 'new.txt': 'nested unique work' },
    })
    await close({
      titan,
      key: 'linked-runtime',
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the nested repository to be saved through the linked folder',
      check: () => cleanedMark({ folder }),
    })
    expect((await cleanupLines({ task: id })).at(-1).status).toMatch(/^cleaned/)

    const saved = readlinkSync(checkout)
    const nested = join(
      saved,
      'vendor/inner',
    )
    expect(lstatSync(nested).isSymbolicLink()).toBe(true)

    for (const path of [
      nested,
      join(
        folder,
        'from-copy/runtime/work/vendor/inner',
      ),
    ]) {
      expect(git({
        cwd: path,
        args: [
          'show',
          `refs/othrys/discarded/${id}:new.txt`,
        ],
      })).toBe('nested unique work')
    }
  },
)

test(
  'a cleanup journal left after the saved folder moved aside, before its link existed, restores the link and finishes the removal',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'journal-window',
    })
    const { id } = await titan.task({ key: 'journal-window' })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        '.env': 'unique settings',
      },
    })
    const original = join(
      titan.folder({ name: 'journal-original' }),
      'work',
    )
    cpSync(
      checkout,
      original,
      {
        recursive: true,
        verbatimSymlinks: true,
      },
    )
    await close({
      titan,
      key: 'journal-window',
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'the real save to finish',
      check: () => cleanedMark({ folder }),
    })
    const kept = readlinkSync(checkout)
    expect(git({
      cwd: kept,
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('unique work')

    await cleanAfter({ hours: HELD_BACK_HOURS })
    const removing = `${checkout}.${randomUUID()}.removing`
    const journal = join(
      process.env.OTHRYS_HOME!,
      'runtime/cleanup-move.json',
    )
    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        // KEEP: the state a kill leaves between renaming the folder to .removing and linking its old path to the verified save.
        unlinkSync(checkout)
        rmSync(join(
          folder,
          'cleaned.json',
        ))
        renameSync(
          original,
          removing,
        )
        mkdirSync(
          dirname(journal),
          { recursive: true },
        )
        writeFileSync(
          journal,
          JSON.stringify({
            from: checkout,
            checking: `${checkout}.${randomUUID()}.checking`,
            removing,
            kept,
          }),
        )
        expect(lstatSync(
          checkout,
          { throwIfNoEntry: false },
        )).toBeUndefined()
        expect(existsSync(removing)).toBe(true)
      },
    })
    expect(existsSync(removing)).toBe(true)

    await cleanAfter({ hours: 0 })
    await until({
      what: 'the interrupted removal to finish',
      check: () => cleanedMark({ folder }) && !existsSync(removing),
    })
    expect(readlinkSync(checkout)).toBe(kept)
    expect(readFileSync(
      join(
        checkout,
        '.env',
      ),
      'utf8',
    )).toBe('unique settings')
    expect(git({
      cwd: checkout,
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('unique work')
    expect(readdirSync(folder).filter(name => name.endsWith('.removing'))).toEqual([])
    expect(existsSync(journal)).toBe(false)
  },
)

test(
  'a repository at the temporary folder root stays with its work while packages, ignored builds and nested checkouts are cleaned',
  async () => {
    const titan = await othrys.titan()
    const key = 'root-temp-repository'
    const {
      folder,
      temp,
    } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    pushedClone({
      path: temp,
      files: {
        'new.txt': 'root unique work',
        '.env': 'root private settings',
        '.gitignore': 'node_modules\n.env\nbuild\nnested\n',
        'node_modules/pkg/index.js': 'installed',
        'build/index.js': 'generated',
      },
    })
    const nested = join(
      temp,
      'nested',
    )
    pushedClone({
      path: nested,
      files: { 'nested.txt': 'nested unique work' },
    })
    await close({
      titan,
      key,
    })
    const preview = await listed({
      titan,
      key,
      root: temp,
    })
    expect(preview.whole).toBe('its temporary folder root is a Git repository; unique work stays here')
    expect(preview.goes).toEqual([
      'build',
      'nested',
      'node_modules',
    ])
    await cleanAfter({ hours: 0 })
    await until({
      what: 'root repository cleanup',
      check: () => cleanedMark({ folder }),
    })
    expect(readFileSync(
      join(
        temp,
        'new.txt',
      ),
      'utf8',
    )).toBe('root unique work')
    expect(readFileSync(
      join(
        temp,
        '.env',
      ),
      'utf8',
    )).toBe('root private settings')
    expect(lstatSync(join(
      temp,
      '.git',
    )).isDirectory()).toBe(true)
    expect(existsSync(join(
      temp,
      'node_modules',
    ))).toBe(false)
    expect(existsSync(join(
      temp,
      'build',
    ))).toBe(false)
    expect(lstatSync(nested).isSymbolicLink()).toBe(true)
    const kept = join(
      folder,
      'from-copy/temp/nested',
    )
    const restore = readFileSync(
      `${kept}.restore.md`,
      'utf8',
    )
    const restored = runRestore({ text: restore })
    expect(readFileSync(
      join(
        restored.folder,
        'nested.txt',
      ),
      'utf8',
    )).toBe('nested unique work')
    expect((await cleanupLines({ task: id })).at(-1).status).toContain(`${basename(temp)}: its temporary folder root is a Git repository`)
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        key,
        '--full',
      ],
    })
    expect(shown.task.notes).toEqual([expect.objectContaining({ source: 'task.cleanup' })])
    const history = await titan.owner({
      args: [
        'task',
        'history',
        key,
        '--full',
      ],
    })
    expect(JSON.stringify(history)).toContain(`Kept ${temp}: its temporary folder root is a Git repository; unique work stays here.`)
  },
)

test(
  'a bare repository at the temporary folder root keeps its Git objects and unique files while packages go',
  async () => {
    const titan = await othrys.titan()
    const key = 'root-temp-bare'
    const {
      folder,
      temp,
    } = await saveTask({
      titan,
      key,
    })
    mkdirSync(
      temp,
      { recursive: true },
    )
    git({
      cwd: temp,
      args: [
        'init',
        '-q',
        '--bare',
        '.',
      ],
    })
    write({
      root: temp,
      files: {
        'payload.txt': 'unique Git object',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    const object = git({
      cwd: temp,
      args: [
        'hash-object',
        '-w',
        'payload.txt',
      ],
    })
    await close({
      titan,
      key,
    })
    expect((await listed({
      titan,
      key,
      root: temp,
    })).whole).toBe('its temporary folder root is a Git repository; unique work stays here')
    await cleanAfter({ hours: 0 })
    await until({
      what: 'bare root cleanup',
      check: () => cleanedMark({ folder }),
    })
    expect(git({
      cwd: temp,
      args: [
        'cat-file',
        '-p',
        object,
      ],
    })).toBe('unique Git object')
    expect(readFileSync(
      join(
        temp,
        'payload.txt',
      ),
      'utf8',
    )).toBe('unique Git object')
    expect(existsSync(join(
      temp,
      'node_modules',
    ))).toBe(false)
  },
)

test(
  'a checkout with a folder named like a glob is saved in one pass after the packages inside it go',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await saveTask({
      titan,
      key: 'glob-name',
    })
    const { id } = await titan.task({ key: 'glob-name' })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        '[ui]/node_modules/pkg/index.js': 'installed',
      },
    })
    await close({
      titan,
      key: 'glob-name',
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the checkout with a glob-named folder to be cleaned',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toBe('cleaned')
    expect(cleanedMark({ folder })).toBe(true)
    expect(git({
      cwd: readlinkSync(checkout),
      args: [
        'show',
        `refs/othrys/discarded/${id}:new.txt`,
      ],
    })).toBe('unique work')
    expect(existsSync(join(
      readlinkSync(checkout),
      '[ui]/node_modules',
    ))).toBe(false)
  },
)

test(
  'a named folder keeps its result without another copy of tracked dependency code already saved by Git',
  async () => {
    const titan = await othrys.titan()
    const key = 'linked-folder-deps'
    const { folder } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'app/report.txt': 'unique report',
        'app/node_modules/pkg/index.js': 'tracked dependency code',
      },
    })
    git({
      cwd: checkout,
      args: [
        'add',
        '--force',
        'app/report.txt',
        'app/node_modules/pkg/index.js',
      ],
    })
    write({
      root: process.env.OTHRYS_HOME!,
      files: {
        'documents/linked-folder-deps.md': `[App](${checkout}/app)\n`,
      },
    })
    await close({
      titan,
      key,
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'named folder cleanup',
      check: () => cleanedMark({ folder }),
    })
    const saved = readlinkSync(checkout)
    expect(readFileSync(
      join(
        saved,
        'app/report.txt',
      ),
      'utf8',
    )).toBe('unique report')
    expect(existsSync(join(
      saved,
      'app/node_modules',
    ))).toBe(false)
    expect(git({
      cwd: saved,
      args: [
        'show',
        `refs/othrys/discarded/${id}:app/node_modules/pkg/index.js`,
      ],
    })).toBe('tracked dependency code')
  },
)

test(
  'a checkout whose Git directory has no index is saved as all new work, restored from its ref, and loses its packages',
  async () => {
    const titan = await othrys.titan()
    const key = 'no-index'
    const { folder } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        'notes/draft.txt': 'unique draft',
        'node_modules/pkg/index.js': 'installed',
        'app/node_modules/pkg/index.js': 'installed too',
      },
    })
    rmSync(join(
      checkout,
      '.git/index',
    ))
    expect(existsSync(join(
      checkout,
      '.git/index',
    ))).toBe(false)
    expect(lstatSync(join(
      checkout,
      '.git',
    )).isDirectory()).toBe(true)
    await close({
      titan,
      key,
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the checkout without an index to be cleaned',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toBe('cleaned')
    expect(cleanedMark({ folder })).toBe(true)

    const saved = readlinkSync(checkout)
    const ref = `refs/othrys/discarded/${id}`

    for (const [
      file,
      text,
    ] of [
        [
          'new.txt',
          'unique work',
        ],
        [
          'notes/draft.txt',
          'unique draft',
        ],
        [
          'before.png',
          'picture',
        ],
      ]) {
      expect(git({
        cwd: saved,
        args: [
          'show',
          `${ref}:${file}`,
        ],
      })).toBe(text)
    }

    for (const packages of [
      'node_modules',
      'app/node_modules',
    ]) {
      expect(existsSync(join(
        saved,
        packages,
      ))).toBe(false)
    }

    const restore = runRestore({
      text: readFileSync(
        `${saved}.restore.md`,
        'utf8',
      ),
    })
    expect(readFileSync(
      join(
        restore.folder,
        'new.txt',
      ),
      'utf8',
    )).toBe('unique work')
    expect(readFileSync(
      join(
        restore.folder,
        'notes/draft.txt',
      ),
      'utf8',
    )).toBe('unique draft')
  },
)

test(
  'an ignored build containing a bare repository keeps its Git objects while installed packages go',
  async () => {
    const titan = await othrys.titan()
    const key = 'bare-build'
    const { folder } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        '.gitignore': 'node_modules\n.env\nbuild\n',
        'new.txt': 'unique work',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    const bare = join(
      checkout,
      'build/archive.git',
    )
    mkdirSync(
      bare,
      { recursive: true },
    )
    git({
      cwd: bare,
      args: [
        'init',
        '-q',
        '--bare',
        '.',
      ],
    })
    renameSync(
      join(
        bare,
        'objects',
      ),
      join(
        bare,
        'object-store',
      ),
    )
    symlinkSync(
      'object-store',
      join(
        bare,
        'objects',
      ),
      'dir',
    )
    write({
      root: bare,
      files: { 'payload.txt': 'unique bare object' },
    })
    const object = git({
      cwd: bare,
      args: [
        'hash-object',
        '-w',
        'payload.txt',
      ],
    })
    await close({
      titan,
      key,
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'bare build cleanup',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('it holds a git repository without a checkout')
    expect(git({
      cwd: bare,
      args: [
        'cat-file',
        '-p',
        object,
      ],
    })).toBe('unique bare object')
    expect(readFileSync(
      join(
        bare,
        'payload.txt',
      ),
      'utf8',
    )).toBe('unique bare object')
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe('unique work')
    expect(existsSync(join(
      checkout,
      'node_modules',
    ))).toBe(false)
    expect(lstatSync(checkout).isSymbolicLink()).toBe(false)
  },
)

test(
  'installed packages holding a bare repository stay when Git cannot read the checkout around them',
  async () => {
    const titan = await othrys.titan()
    const key = 'bare-in-packages'
    const { folder } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    const checkout = join(
      folder,
      'work',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    const bare = join(
      checkout,
      'node_modules/vendored.git',
    )
    mkdirSync(
      bare,
      { recursive: true },
    )
    git({
      cwd: bare,
      args: [
        'init',
        '-q',
        '--bare',
        '.',
      ],
    })
    write({
      root: bare,
      files: { 'payload.txt': 'unique vendored object' },
    })
    const object = git({
      cwd: bare,
      args: [
        'hash-object',
        '-w',
        'payload.txt',
      ],
    })
    writeFileSync(
      join(
        checkout,
        '.git/index',
      ),
      'corrupt',
    )
    await close({
      titan,
      key,
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the packages with a bare repository to be kept',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    expect(line.status).toContain('work: git cannot read its checkout')
    expect(line.status).toContain('work/node_modules: it holds a git repository without a checkout')
    expect(git({
      cwd: bare,
      args: [
        'cat-file',
        '-p',
        object,
      ],
    })).toBe('unique vendored object')
    expect(existsSync(join(
      checkout,
      'node_modules/pkg/index.js',
    ))).toBe(true)
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe('unique work')
    expect(lstatSync(checkout).isSymbolicLink()).toBe(false)
  },
)

// KEEP: the super-user reads a file with no permissions, so the failure this test needs cannot happen there.
test.skipIf(process.getuid?.() === 0)(
  'an unreadable ignored file keeps only its own checkout while the task\'s other packages and builds still go',
  async () => {
    const titan = await othrys.titan()
    const key = 'unreadable-ignored-file'
    const { folder } = await saveTask({
      titan,
      key,
    })
    const { id } = await titan.task({ key })
    const checkout = join(
      folder,
      'checkout-with-unreadable-file',
    )
    const settings = join(
      checkout,
      '.env',
    )
    const shared = join(
      folder,
      'lib',
    )
    pushedClone({
      path: checkout,
      files: {
        'new.txt': 'unique work',
        '.env': 'unreadable settings',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    pushedClone({
      path: shared,
      files: {
        '.gitignore': 'node_modules\n.env\ndist\n',
        'lib.txt': 'unique library work',
        'dist/index.js': 'built',
        'node_modules/pkg/index.js': 'installed',
      },
    })
    write({
      root: folder,
      files: { 'tool/node_modules/pkg/index.js': 'installed' },
    })
    chmodSync(
      settings,
      0o000,
    )
    onTestFinished(() => {
      if (existsSync(settings)) {
        chmodSync(
          settings,
          0o600,
        )
      }
    })
    await close({
      titan,
      key,
    })
    await cleanAfter({ hours: 0 })
    const line = await until({
      what: 'the cleanup to keep the checkout with an unreadable file',
      check: async () => (await cleanupLines({ task: id })).at(-1),
    })
    chmodSync(
      settings,
      0o600,
    )
    expect(line.status).toContain('checkout-with-unreadable-file')
    expect(line.status).toContain('EACCES')
    expect(line.status).toContain('checkout-with-unreadable-file/.env')
    expect(lstatSync(checkout).isSymbolicLink()).toBe(false)
    expect(readFileSync(
      settings,
      'utf8',
    )).toBe('unreadable settings')
    expect(readFileSync(
      join(
        checkout,
        'new.txt',
      ),
      'utf8',
    )).toBe('unique work')
    expect(existsSync(join(
      checkout,
      'node_modules',
    ))).toBe(false)
    expect(existsSync(join(
      folder,
      'tool/node_modules',
    ))).toBe(false)
    expect(lstatSync(shared).isSymbolicLink()).toBe(true)
    const savedLibrary = readlinkSync(shared)
    const restoredLibrary = runRestore({
      text: readFileSync(
        `${savedLibrary}.restore.md`,
        'utf8',
      ),
    })
    expect(readFileSync(
      join(
        restoredLibrary.folder,
        'lib.txt',
      ),
      'utf8',
    )).toBe('unique library work')

    for (const name of [
      'dist',
      'node_modules',
    ]) {
      expect(existsSync(join(
        shared,
        name,
      ))).toBe(false)
    }

    expect(readdirSync(folder).filter(name => /\.(?:checking|removing)$/.test(name))).toEqual([])
    expect(cleanedMark({ folder })).toBe(false)
  },
)

test(
  'a python environment inside a folder a document links to goes without a copy of its installed files',
  async () => {
    const titan = await othrys.titan()
    const key = 'linked-python-environment'
    const { folder } = await saveTask({
      titan,
      key,
    })
    write({
      root: folder,
      files: {
        'app/notes.md': 'notes',
        'app/.venv/pyvenv.cfg': 'home = /usr/bin',
        'app/.venv/lib/site.py': 'installed',
      },
    })
    write({
      root: process.env.OTHRYS_HOME!,
      files: { 'documents/linked-python-environment.md': `[App](${folder}/app/)\n` },
    })
    await close({
      titan,
      key,
    })
    await cleanAfter({ hours: 0 })
    await until({
      what: 'python environment cleanup',
      check: () => cleanedMark({ folder }),
    })
    expect(existsSync(join(
      folder,
      'app/.venv',
    ))).toBe(false)
    expect(existsSync(join(
      folder,
      'from-copy',
    ))).toBe(false)
    expect(readFileSync(
      join(
        folder,
        'app/notes.md',
      ),
      'utf8',
    )).toBe('notes')
  },
)
