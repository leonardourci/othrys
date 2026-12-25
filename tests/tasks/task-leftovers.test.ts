// Runs for: apps/server/tasks
// Holds: what `othrys clean` lists for a closed task: caches, Python environments, pushed clones, the entries of its temp folder and the packages of its kept copy, why each checkout with work of its own, linked file, phone release or folder in use stays, and that the cleanup deletes exactly what the list let go, except a clone whose commits its remote no longer has or whose remote does not answer.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { readSettings } from '#settings/store.ts'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { editSettings } from '../setup/settings-file.ts'
import { git } from '../setup/upgrade.ts'

const CACHE_MARK = 'Signature: 8a477f597d28d172789f06886806bc55\n'
// KEEP: the clones name https://example.test/, which Git reads from this folder.
const remotes = join(
  process.env.TMPDIR!,
  'remotes',
)
let othrys: Othrys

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
  'a temp folder goes entry by entry, keeps linked files and unsaved checkouts, and stays whole while a program has it as TMPDIR',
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
      files: { 'documents/temp-report.md': `[Report](${temp}/report.html)\n` },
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
}: {
  titan: Titan
  key: string
}) => {
  const project = await createProject({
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
  'the kept copy of a closed task may lose its packages but not its work, and none while another copy links to them',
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
    expect(await list()).toEqual({
      goes: [
        'dist',
        'node_modules',
      ],
      stays: {},
      whole: undefined,
    })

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
  'the cleanup deletes exactly what the list let go, except a clone whose commits its remote no longer has or whose remote does not answer',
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
    ].flatMap(root => readdirSync(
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
    expect(allFiles()).toEqual(before.filter(file => !gone.some(path => file === path || file.startsWith(`${path}/`))))
    expect(git({
      cwd: copy,
      args: [
        'worktree',
        'list',
      ],
    })).not.toContain(worktree)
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
