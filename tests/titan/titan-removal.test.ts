// Runs for: apps/server/chat, apps/server/messages, apps/server/titan, apps/server/upgrade, apps/web/src/titan
import { taskLease } from '#routine-helper/leases.ts'
import { loadTitan } from '#store/store.ts'
import { readEvents } from '#store/event-log.ts'
import { titanDir } from '#store/home-migration.ts'
import { once } from 'node:events'
import { titanRemoval, infoPath, processStart } from '#app/server-state.ts'
import { spawn } from 'node:child_process'
import { stopOldHost, trackChildren } from '#agents/children.ts'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/storage.ts'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { legacyDuplicate } from '../setup/legacy.ts'
import { createProject } from '../setup/projects.ts'
import { git } from '../setup/upgrade.ts'
import { removeScratch } from '../setup/scratch.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

function projectFolder({
  titan,
  name,
}: {
  titan: Titan
  name: string
}) {
  const folder = titan.folder({ name })
  git({
    cwd: folder,
    args: [
      'init',
      '-b',
      'main',
    ],
  })
  writeFileSync(
    join(
      folder,
      'source.txt',
    ),
    'base',
  )
  git({
    cwd: folder,
    args: [
      'add',
      '.',
    ],
  })
  git({
    cwd: folder,
    args: [
      'commit',
      '-m',
      'base',
    ],
  })

  return folder
}

function landWork({
  copy,
  project,
}: {
  copy: string
  project: string
}) {
  git({
    cwd: copy,
    args: [
      'add',
      '--all',
      '--force',
      '.',
    ],
  })
  const changed = git({
    cwd: copy,
    args: [
      'status',
      '--porcelain',
    ],
  })

  if (changed.trim()) {
    git({
      cwd: copy,
      args: [
        'commit',
        '-m',
        'Land fixture work',
      ],
    })
  }

  const head = git({
    cwd: copy,
    args: [
      'rev-parse',
      'HEAD',
    ],
  }).trim()
  git({
    cwd: project,
    args: [
      'merge',
      '--no-edit',
      head,
    ],
  })
}

async function startCommandCopy({
  titan,
  project,
  key,
  command,
}: {
  titan: Titan
  project: string
  key: string
  command: string
}): Promise<string> {
  await titan.owner({
    args: [
      'project',
      'set',
      project,
      '--copy',
      command,
    ],
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      key,
      '--title',
      `Copy ${key}`,
      '--project',
      project,
    ],
  })

  return (await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })).agent.folder
}

test(
  'removal protects unlanded copies then runs directly, detaches its projects and keeps history after restart',
  async () => {
    const caller = await othrys.titan()
    const target = await othrys.titan({
      id: 'default',
      create: false,
    })
    const folder = projectFolder({
      titan: target,
      name: 'shared',
    })

    await target.owner({
      args: [
        'project',
        'add',
        folder,
        '--landing',
        'branch',
      ],
    })
    const shared = await legacyDuplicate({
      othrys,
      id: 'legacy-reader',
      projects: [
        {
          path: folder,
          landing: 'branch',
        },
      ],
    })

    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'lost',
        '--title',
        'Unlanded narwhal',
        '--project',
        folder,
      ],
    })
    const started = await target.owner({
      args: [
        'task',
        'start',
        'lost',
      ],
    })
    const copy = started.agent.folder as string
    const worker = await target.agent({ cwd: copy })
    writeFileSync(
      join(
        copy,
        'unlanded.txt',
      ),
      'discard this',
    )
    await target.owner({
      args: [
        'link',
        'lost',
        '--url',
        'https://github.com/o/shop/pull/999',
        '--state',
        'open',
      ],
    })
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'moved',
        '--title',
        'Moved',
        '--project',
        folder,
      ],
    })
    const movedCopy = (await target.owner({
      args: [
        'task',
        'start',
        'moved',
      ],
    })).agent.folder as string
    await target.owner({
      args: [
        'task',
        'stop',
        'moved',
      ],
    })
    await target.owner({
      args: [
        'task',
        'move',
        'moved',
        '--to-titan',
        shared.id,
      ],
    })
    writeFileSync(
      join(
        movedCopy,
        'moved.txt',
      ),
      'surviving work',
    )
    await shared.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'neighbor',
        '--title',
        'Neighbor',
        '--project',
        folder,
      ],
    })
    const neighbor = (await shared.owner({
      args: [
        'task',
        'start',
        'neighbor',
      ],
    })).agent.folder as string
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'pooled',
        '--title',
        'Pooled',
        '--project',
        folder,
      ],
    })
    const pooled = (await target.owner({
      args: [
        'task',
        'start',
        'pooled',
      ],
    })).agent.folder as string
    await target.owner({
      args: [
        'task',
        'copy',
        'pooled',
        'remove',
        '--safe',
      ],
    })
    expect((await target.owner({
      args: [
        'task',
        'copy',
        'pooled',
      ],
    })).copy.state).toBe('removed')
    expect(existsSync(pooled)).toBe(true)

    writeFileSync(
      join(
        neighbor,
        'neighbor.txt',
      ),
      'keep this work',
    )

    writeFileSync(
      join(
        pooled,
        'dirty-pool.txt',
      ),
      'unrecorded work',
    )
    const unrelatedFile = join(
      pooled,
      '..',
      'outside-checkouts.txt',
    )
    writeFileSync(
      unrelatedFile,
      'keep this file',
    )
    await shared.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'released-neighbor',
        '--title',
        'Released neighbor',
        '--project',
        folder,
      ],
    })
    const foreignPool = (await shared.owner({
      args: [
        'task',
        'start',
        'released-neighbor',
      ],
    })).agent.folder as string
    await shared.owner({
      args: [
        'task',
        'copy',
        'released-neighbor',
        'remove',
        '--safe',
      ],
    })
    expect((await shared.owner({
      args: [
        'task',
        'copy',
        'released-neighbor',
      ],
    })).copy.state).toBe('removed')
    await shared.owner({
      args: [
        'task',
        'detach',
        'released-neighbor',
      ],
    })
    expect(existsSync(foreignPool)).toBe(true)

    const session = await caller.chat({ text: 'remove the other Titan' })
    const unsafe = await caller.as({ session }).refused({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(unsafe.code).toBe('CONFLICT')
    expect(unsafe.error).toContain('unlanded')
    expect((await caller.ownerRefused({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })).code).toBe('CONFLICT')
    expect(existsSync(copy)).toBe(true)
    landWork({
      copy,
      project: folder,
    })
    landWork({
      copy: pooled,
      project: folder,
    })
    const parkedForeignPool = join(
      process.env.TMPDIR!,
      'parked-foreign-copy',
    )
    const normal = await othrys.titan()
    await normal.owner({
      args: [
        'project',
        'add',
        folder,
        '--landing',
        'branch',
      ],
    })
    const foreignContents = readFileSync(
      join(
        foreignPool,
        'source.txt',
      ),
      'utf8',
    )
    await caller.owner({
      args: [
        'titan',
        'remove',
        normal.id,
      ],
    })
    expect(readFileSync(
      join(
        foreignPool,
        'source.txt',
      ),
      'utf8',
    )).toBe(foreignContents)
    expect(git({
      cwd: folder,
      args: [
        'worktree',
        'list',
        '--porcelain',
      ],
    })).toContain(foreignPool)
    renameSync(
      foreignPool,
      parkedForeignPool,
    )

    try {
      await caller.owner({
        args: [
          'titan',
          'remove',
          target.id,
        ],
      })
      expect(git({
        cwd: folder,
        args: [
          'worktree',
          'list',
          '--porcelain',
        ],
      }))
        .toContain('worktree ' + foreignPool)
    } finally {
      renameSync(
        parkedForeignPool,
        foreignPool,
      )
    }

    expect(existsSync(copy)).toBe(false)
    expect(existsSync(pooled)).toBe(false)
    expect(existsSync(neighbor)).toBe(true)
    expect(existsSync(foreignPool)).toBe(true)
    expect(readFileSync(
      unrelatedFile,
      'utf8',
    )).toBe('keep this file')
    expect(readFileSync(
      join(
        movedCopy,
        'moved.txt',
      ),
      'utf8',
    )).toBe('surviving work')
    expect(readFileSync(
      join(
        neighbor,
        'neighbor.txt',
      ),
      'utf8',
    )).toBe('keep this work')
    expect(readFileSync(
      join(
        folder,
        'source.txt',
      ),
      'utf8',
    )).toBe('base')
    expect(existsSync(folder)).toBe(true)
    const worktrees = git({
      cwd: folder,
      args: [
        'worktree',
        'list',
        '--porcelain',
      ],
    })
    expect(worktrees).not.toContain(pooled)
    expect(worktrees).toContain(neighbor)
    expect(worktrees).toContain(movedCopy)
    expect(worker.closed).toBe(true)
    const advertised = JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    )).url
    expect(new URL(advertised).pathname).toBe('/')
    const response = await fetch(advertised)
    expect(response.status).toBe(200)
    expect(new URL(response.url).pathname).not.toBe(`/titan/${target.id}/`)

    expect((await caller.owner({
      args: [
        'titan',
        'list',
      ],
    })).titans.some((titan: { id: string }) => titan.id === target.id)).toBe(false)
    expect((await shared.owner({
      args: [
        'project',
        'show',
        folder,
      ],
    })).project).toBeDefined()
    expect(loadTitan({ titanId: target.id }).state.config?.removed).toBe(true)
    await othrys.restart()
    expect((await caller.owner({
      args: [
        'titan',
        'list',
      ],
    })).titans.some((titan: { id: string }) => titan.id === target.id)).toBe(false)
    expect(readEvents({
      titanId: target.id,
      types: ['task.created'],
    })).toHaveLength(3)
    expect((await target.ownerRefused({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'resurrection',
      ],
    })).code).toBe('NOT_FOUND')
  },
)

test(
  'removal runs for the caller and page without confirmation',
  async () => {
    const caller = await othrys.titan()
    const target = await othrys.titan()
    const page = await caller.page()
    const result = await page.send({
      name: 'titan',
      args: [
        'remove',
        target.id,
      ],
    })
    expect(result).toMatchObject({
      type: 'receipt',
      removed: target.id,
    })
    expect(result).not.toHaveProperty('confirmation')
    page.close()
    const own = await caller.owner({
      args: [
        'titan',
        'remove',
        caller.id,
      ],
    })
    expect(own.removed).toBe(caller.id)
    expect(own.notices).toBeDefined()
  },
)

test(
  'permanent child cleanup stops worker processes and tools with no task assignment',
  async ({ onTestFinished }) => {
    const titan = await othrys.titan()
    const children = trackChildren({ titanId: titan.id })
    const worker = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    )
    const helper = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    )
    onTestFinished(async () => {
      await Promise.all([
        worker,
        helper,
      ].map(async child => {
        if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
          return
        }

        child.kill('SIGKILL')
        await until({
          what: 'the test child to exit',
          check: () => child.exitCode !== null || child.signalCode !== null,
        })
      }))
    })
    await children.spawned({ child: worker })
    children.associate({
      pid: worker.pid!,
      task: 'worker',
    })
    await children.spawned({ child: helper })
    await trackChildren({ titanId: titan.id }).stopAll()
    await until({
      what: 'the task worker to exit',
      check: () => worker.exitCode !== null || worker.signalCode !== null,
    })
    await until({
      what: 'unassigned helper tools to exit',
      check: () => helper.exitCode !== null || helper.signalCode !== null,
    })
  },
)

test(
  'a legacy host recorded as a single process is stopped',
  async ({ onTestFinished }) => {
    const folder = join(
      othrysHome(),
      'native',
    )
    const path = join(
      folder,
      'owner.json',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const child = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      { stdio: 'ignore' },
    )
    onTestFinished(() => {
      child.kill('SIGKILL')
      rmSync(
        path,
        { force: true },
      )
    })
    const pid = child.pid

    if (pid === undefined) {
      throw new Error('The legacy host did not start')
    }

    const start = await processStart({
      pid,
      localTime: true,
    })
    expect(start).not.toBeNull()
    writeFileSync(
      path,
      JSON.stringify({
        pid,
        start,
      }),
    )
    await stopOldHost()
    await until({
      what: 'the legacy host to exit',
      check: () => child.exitCode !== null || child.signalCode !== null,
    })
  },
)

test(
  'a partial removal fences writes and resumes after restart without recreating discarded copies',
  async () => {
    const caller = await othrys.titan()
    const target = await othrys.titan()
    const folder = projectFolder({
      titan: target,
      name: 'recovery',
    })
    await target.owner({
      args: [
        'project',
        'add',
        folder,
        '--landing',
        'branch',
      ],
    })
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'first',
        '--title',
        'First',
        '--project',
        folder,
      ],
    })
    const first = (await target.owner({
      args: [
        'task',
        'start',
        'first',
      ],
    })).agent.folder as string
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'locked',
        '--title',
        'Locked',
        '--project',
        folder,
      ],
    })
    const locked = (await target.owner({
      args: [
        'task',
        'start',
        'locked',
      ],
    })).agent.folder as string
    await target.owner({
      args: [
        'task',
        'copy',
        'locked',
        'remove',
        '--safe',
      ],
    })
    expect(existsSync(locked)).toBe(true)
    git({
      cwd: folder,
      args: [
        'worktree',
        'lock',
        locked,
      ],
    })
    const failed = await caller.ownerRefused({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(failed.code).toBe('CONFLICT')
    expect(failed.error).toContain('git could not remove')
    expect(existsSync(first)).toBe(false)
    expect(existsSync(locked)).toBe(true)
    expect((await target.ownerRefused({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Competing write',
      ],
    })).code).toBe('CONFLICT')
    await othrys.restart()
    expect(existsSync(first)).toBe(false)
    expect(existsSync(locked)).toBe(true)
    expect((await target.ownerRefused({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Competing write after restart',
      ],
    })).code).toBe('CONFLICT')
    expect((await caller.owner({
      args: [
        'titan',
        'list',
      ],
    })).titans).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: caller.id }),
      expect.objectContaining({ id: target.id }),
    ]))
    const legacy = await legacyDuplicate({
      othrys,
      id: `recovery-${target.id}`,
      projects: [
        {
          path: folder,
          landing: 'branch',
        },
      ],
    })
    git({
      cwd: folder,
      args: [
        'worktree',
        'unlock',
        locked,
      ],
    })
    await othrys.restart({
      whileStopped: () => {
        removeScratch({
          path: join(
            process.env.OTHRYS_HOME!,
            'titans',
            legacy.id,
          ),
        })
      },
    })
    expect(existsSync(locked)).toBe(false)
    expect(git({
      cwd: folder,
      args: [
        'worktree',
        'list',
        '--porcelain',
      ],
    })).not.toContain(locked)
    expect((await caller.owner({
      args: [
        'titan',
        'list',
      ],
    })).titans.some((titan: { id: string }) => titan.id === target.id)).toBe(false)
  },
)

test(
  'new ignored work written during landing checks or while stopping tools keeps the copy until a direct retry',
  async ({ onTestFinished }) => {
    const caller = await othrys.titan()
    const target = await othrys.titan()
    const folder = projectFolder({
      titan: target,
      name: 'changed-work',
    })
    await target.owner({
      args: [
        'project',
        'add',
        folder,
        '--landing',
        'branch',
      ],
    })
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'changed',
        '--title',
        'Changed',
        '--project',
        folder,
      ],
    })
    const copy = (await target.owner({
      args: [
        'task',
        'start',
        'changed',
      ],
    })).agent.folder as string
    writeFileSync(
      join(
        copy,
        '.gitignore',
      ),
      'new-work.txt\n',
    )
    landWork({
      copy,
      project: folder,
    })
    const workPath = join(
      copy,
      'new-work.txt',
    )
    const gitBin = target.folder({ name: 'git-during-landing-check' })
    const counter = join(
      gitBin,
      'status-count',
    )
    writeFileSync(
      join(
        gitBin,
        'git',
      ),
      `#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
const result = spawnSync('/usr/bin/git', args)
if (args[0] === '-C' && args[1] === ${JSON.stringify(copy)} && args[2] === 'status' && args.includes('--untracked-files=normal')) {
  const count = existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, 'utf8')) + 1 : 1
  writeFileSync(${JSON.stringify(counter)}, String(count))
  if (count === 2) writeFileSync(${JSON.stringify(workPath)}, 'keep during landing check')
}
process.stdout.write(result.stdout ?? '')
process.stderr.write(result.stderr ?? '')
process.exit(result.status ?? 1)
`,
      { mode: 0o755 },
    )
    const previousPath = process.env.PATH
    process.env.PATH = `${gitBin}:${previousPath}`

    try {
      const duringCheck = await caller.ownerRefused({
        args: [
          'titan',
          'remove',
          target.id,
        ],
      })
      expect(duringCheck.code).toBe('CONFLICT')
      expect(readFileSync(
        workPath,
        'utf8',
      )).toBe('keep during landing check')
    } finally {
      process.env.PATH = previousPath
    }

    rmSync(workPath)
    const currentTask = (await target.owner({
      args: [
        'task',
        'show',
        'changed',
        '--full',
      ],
    })).task
    const releaseLease = taskLease({
      titanId: target.id,
      task: currentTask.id,
      actor: 'helper:active',
    })

    try {
      expect((await target.ownerRefused({
        args: [
          'task',
          'copy',
          'changed',
          'remove',
          '--discard',
        ],
      })).code).toBe('TASK_LEASED')
      expect(existsSync(copy)).toBe(true)
    } finally {
      releaseLease()
    }

    const trackedRace = join(
      copy,
      'tracked-race.txt',
    )
    writeFileSync(
      trackedRace,
      'landed version',
    )
    landWork({
      copy,
      project: folder,
    })
    writeFileSync(
      trackedRace,
      'original unsaved work',
    )
    rmSync(
      counter,
      { force: true },
    )
    writeFileSync(
      join(
        gitBin,
        'git',
      ),
      `#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
let count = 0
if (args[0] === '-C' && args[1] === ${JSON.stringify(copy)} && args[2] === 'status' && args.includes('--untracked-files=normal')) {
  count = existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, 'utf8')) + 1 : 1
  writeFileSync(${JSON.stringify(counter)}, String(count))
  if (count === 1) writeFileSync(${JSON.stringify(trackedRace)}, 'landed version')
}
const result = spawnSync('/usr/bin/git', args)
if (count === 2) writeFileSync(${JSON.stringify(trackedRace)}, 'original unsaved work')
process.stdout.write(result.stdout ?? '')
process.stderr.write(result.stderr ?? '')
process.exit(result.status ?? 1)
`,
      { mode: 0o755 },
    )
    process.env.PATH = `${gitBin}:${previousPath}`

    try {
      expect((await caller.ownerRefused({
        args: [
          'titan',
          'remove',
          target.id,
        ],
      })).code).toBe('CONFLICT')
      expect(readFileSync(
        trackedRace,
        'utf8',
      )).toBe('original unsaved work')
    } finally {
      process.env.PATH = previousPath
    }

    writeFileSync(
      trackedRace,
      'landed version',
    )
    const lateWork = join(
      copy,
      'late-untracked.txt',
    )
    writeFileSync(
      join(
        gitBin,
        'git',
      ),
      `#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('worktree') && args.includes('move') && args.at(-2) === ${JSON.stringify(copy)}) {
  writeFileSync(${JSON.stringify(lateWork)}, 'Keep the late edit')
}
const result = spawnSync('/usr/bin/git', args)
process.stdout.write(result.stdout ?? '')
process.stderr.write(result.stderr ?? '')
process.exit(result.status ?? 1)
`,
      { mode: 0o755 },
    )
    process.env.PATH = `${gitBin}:${previousPath}`

    try {
      const kept = await target.owner({
        args: [
          'task',
          'copy',
          'changed',
          'remove',
          '--discard',
        ],
      })
      expect(kept.copy.state).toBe('flagged')
      expect(readFileSync(
        lateWork,
        'utf8',
      )).toBe('Keep the late edit')
    } finally {
      process.env.PATH = previousPath
      rmSync(
        lateWork,
        { force: true },
      )
    }

    const tool = spawn(
      process.execPath,
      [
        '-e',
        "process.once('SIGTERM', () => { require('node:fs').writeFileSync(process.argv[1], 'keep new work'); process.exit(0) }); process.send('ready'); setInterval(() => {}, 1000)",
        workPath,
      ],
      {
        detached: true,
        stdio: [
          'ignore',
          'ignore',
          'ignore',
          'ipc',
        ],
      },
    )
    onTestFinished(() => {
      tool.kill('SIGKILL')
    })
    await once(
      tool,
      'message',
    )
    await trackChildren({ titanId: target.id }).spawned({ child: tool })
    const refused = await caller.ownerRefused({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(refused.code).toBe('CONFLICT')
    expect(refused.error).toContain('Checkout work changed')
    expect(readFileSync(
      workPath,
      'utf8',
    )).toBe('keep new work')
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Created after removal refusal',
      ],
    })
    await othrys.restart()
    expect(existsSync(copy)).toBe(true)
    landWork({
      copy,
      project: folder,
    })
    await caller.owner({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(existsSync(copy)).toBe(false)
  },
)

test(
  'command copies cannot contain another registered source project',
  async () => {
    const target = await othrys.titan()
    const folder = projectFolder({
      titan: target,
      name: 'command-project',
    })
    const nested = projectFolder({
      titan: target,
      name: 'copy-container/source',
    })
    const root = join(
      nested,
      '..',
    )
    await target.owner({
      args: [
        'project',
        'add',
        nested,
      ],
    })
    await target.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await target.owner({
      args: [
        'project',
        'set',
        folder,
        '--copy',
        `printf '%s\n' '${root}'`,
      ],
    })
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'unsafe',
        '--title',
        'Unsafe copy',
        '--project',
        folder,
      ],
    })
    const refusal = await target.ownerRefused({
      args: [
        'task',
        'start',
        'unsafe',
      ],
    })
    expect(refusal.code).toBe('CONFLICT')
    expect(refusal.error).toContain('contains a project')
    expect(readFileSync(
      join(
        nested,
        'source.txt',
      ),
      'utf8',
    )).toBe('base')
  },
)

test(
  'removing a Titan keeps the live folders made by a copy command, with their other branches and stashes, and they do not hold back removing the next Titan',
  async ({ onTestFinished }) => {
    const caller = await othrys.titan()
    const target = await othrys.titan()
    const folder = await createProject({
      titan: target,
      landing: 'branch',
      name: 'command-copies',
    })
    const clone = await startCommandCopy({
      titan: target,
      project: folder,
      key: 'clone',
      command: `git clone -q "$OTHRYS_PROJECT" '${folder}-clone' && echo '${folder}-clone'`,
    })
    const worktree = await startCommandCopy({
      titan: target,
      project: folder,
      key: 'worktree',
      command: 'git worktree add -q --detach "$OTHRYS_HOME/copies/by-command" && echo "$OTHRYS_HOME/copies/by-command"',
    })
    onTestFinished(() => {
      git({
        cwd: folder,
        args: [
          'worktree',
          'remove',
          '--force',
          worktree,
        ],
      })
    })
    git({
      cwd: clone,
      args: [
        'switch',
        '-q',
        '-c',
        'experiment',
      ],
    })
    git({
      cwd: clone,
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'Try another layout',
      ],
    })
    git({
      cwd: clone,
      args: [
        'switch',
        '-q',
        'main',
      ],
    })
    writeFileSync(
      join(
        clone,
        'README.md',
      ),
      'half done',
    )
    git({
      cwd: clone,
      args: [
        'stash',
        'push',
        '-m',
        'Half a layout',
      ],
    })

    await caller.owner({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })

    expect(existsSync(clone)).toBe(true)
    expect(git({
      cwd: clone,
      args: [
        'log',
        '-1',
        '--format=%s',
        'experiment',
      ],
    })).toBe('Try another layout')
    expect(git({
      cwd: clone,
      args: [
        'stash',
        'list',
      ],
    })).toContain('Half a layout')
    expect(existsSync(worktree)).toBe(true)

    const next = await othrys.titan()
    const removal = await caller.owner({
      args: [
        'titan',
        'remove',
        next.id,
      ],
    })
    expect(removal.removed).toBe(next.id)
    expect(existsSync(worktree)).toBe(true)
  },
)

test(
  'a settled folder of a copy command does not hold back removing its Titan',
  async () => {
    const caller = await othrys.titan()
    const target = await othrys.titan()
    const folder = await createProject({
      titan: target,
      landing: 'branch',
      name: 'settled-command-copy',
    })
    const clone = await startCommandCopy({
      titan: target,
      project: folder,
      key: 'settled',
      command: `git clone -q "$OTHRYS_PROJECT" '${folder}-clone' && echo '${folder}-clone'`,
    })
    const settled = await target.owner({
      args: [
        'task',
        'copy',
        'settled',
        'remove',
        '--safe',
      ],
    })
    expect(settled.copy.state).toBe('removed')

    const removal = await caller.owner({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })

    expect(removal.removed).toBe(target.id)
    expect(existsSync(clone)).toBe(true)
  },
)

test(
  'daemon shutdown joins a permanent close while its tools stop',
  async ({ onTestFinished }) => {
    const target = await othrys.titan()
    const child = spawn(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM', () => process.send('stopping')); process.send('ready'); setInterval(() => {}, 1000)",
      ],
      {
        detached: true,
        stdio: [
          'ignore',
          'ignore',
          'ignore',
          'ipc',
        ],
      },
    )
    onTestFinished(() => {
      child.kill('SIGKILL')
    })
    await once(
      child,
      'message',
    )
    await trackChildren({ titanId: target.id }).spawned({ child })
    const stopping = once(
      child,
      'message',
    )
    const permanent = titanRemoval.close!({ titanId: target.id })
    await stopping
    await othrys.restart({
      whileStopped: () => {
        expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
      },
    })
    await permanent
  },
)

test(
  'failed tool shutdown keeps copies and a retry stops persisted tools before deleting',
  async ({ onTestFinished }) => {
    const caller = await othrys.titan()
    const target = await othrys.titan()
    const folder = projectFolder({
      titan: target,
      name: 'stop-retry',
    })
    await target.owner({
      args: [
        'project',
        'add',
        folder,
        '--landing',
        'branch',
      ],
    })
    await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'retry',
        '--title',
        'Retry',
        '--project',
        folder,
      ],
    })
    const copy = (await target.owner({
      args: [
        'task',
        'start',
        'retry',
      ],
    })).agent.folder as string
    const child = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    )
    onTestFinished(() => {
      child.kill('SIGKILL')
    })
    await trackChildren({ titanId: target.id }).spawned({ child })
    const path = join(
      titanDir({ titanId: target.id }),
      'children.json',
    )
    const recorded = readFileSync(
      path,
      'utf8',
    )
    writeFileSync(
      path,
      JSON.stringify([{ pid: child.pid }]),
    )
    const refused = await caller.ownerRefused({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(refused.error).toContain('Cannot verify recorded processes')
    expect(existsSync(copy)).toBe(true)
    expect(child.exitCode).toBe(null)
    writeFileSync(
      path,
      recorded,
    )
    writeFileSync(
      join(
        copy,
        'work-after-failed-stop.txt',
      ),
      'included in the retry preview',
    )
    landWork({
      copy,
      project: folder,
    })
    await caller.owner({
      args: [
        'titan',
        'remove',
        target.id,
      ],
    })
    expect(existsSync(copy)).toBe(false)
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  },
)
