// Runs for: apps/server/changelog, apps/server/github, apps/server/projects, apps/server/tasks, apps/web/src/projects
// Holds: task copies, both landing rules, the pull request merge gate, fast-forward branch landing, and a project refresh that waits for another server's, also when that server is killed.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { fakeGithubTools } from '../setup/github.ts'
import { symlinkSync as linkCopyFolder, unlinkSync as unlinkCopyFolder } from 'node:fs'
import type { Socket } from 'node:net'
import { withWriter } from '#store/writer.ts'
import { base } from '#cli/command-meta.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { workerLine } from '../setup/worker-log.ts'
import { readEvents } from '#store/event-log.ts'
import { pauseGit } from '../setup/git-gate.ts'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest'
import { parsed, operation, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const PAGE_COMMAND = join(
  import.meta.dirname,
  '..',
  'setup',
  'fixtures',
  'page-command.mjs',
)
import { git } from '../setup/upgrade.ts'
import { legacyDuplicate } from '../setup/legacy.ts'
import { createProject } from '../setup/projects.ts'
import { loadTitan } from '#store/store.ts'
import type { Link } from '#tasks/delivery/model.ts'
import type { TaskCopy } from '#projects/model.ts'
import { githubApi } from '#github/api.ts'
import { pullRequestMergeOutcome } from '#github/merge-evidence.ts'
import { columnOf, savedSettings } from '../setup/settings-file.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { closeNativeHomes, nativeHome } from '#store/native-home.ts'
import { settleDone } from '#projects/copies.ts'
import { refreshProject } from '#projects/refresh.ts'
import type { ProjectRefresh } from '#projects/refresh-types.ts'
import { removeCopy } from '#projects/copy-check.ts'
import { useFakeClock } from '../setup/clock.ts'

let othrys: Othrys
let stopServer: Othrys['stop'] | undefined
let github: string
const scratch = process.env.TMPDIR

if (!scratch) {
  throw new Error('Project tests require a scratch TMPDIR')
}

const environment = { ...process.env }

beforeEach(async () => {
  const root = mkdtempSync(join(
    scratch,
    'projects-',
  ))

  for (const [
    key,
    folder,
  ] of Object.entries({
      TMPDIR: 'tmp',
      OTHRYS_HOME: 'othrys',
      CLAUDE_CONFIG_DIR: 'claude',
      CODEX_HOME: 'codex',
    })) {
    const path = join(
      root,
      folder,
    )
    mkdirSync(path)
    process.env[key] = path
  }

  github = join(
    root,
    'github',
  )
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  // Pull request state comes from this fake gh, never GitHub.
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys({ queueDelay: 100 })
  stopServer = () => othrys.stop()
})

afterEach(async () => {
  try {
    await stopServer?.()
  } finally {
    stopServer = undefined

    try {
      await closeNativeHomes()
    } finally {
      process.env = { ...environment }
    }
  }
})

const pullRequest = ({
  number,
  state,
}: {
  number: number
  state: 'open' | 'merged'
}) => writeRecord({
  file: join(
    github,
    'o',
    'shop',
    `${number}.json`,
  ),
  content: JSON.stringify({
    state,
    title: 'Add the cart',
  }),
})

test(
  'Titans share the home copy pool and keep another Titan’s attached checkout reserved',
  async () => {
    const source = await othrys.titan()
    const target = await othrys.titan()
    const project = await createProject({
      titan: source,
      landing: 'branch',
      name: 'shared-copy-pool',
    })
    await target.owner({
      args: [
        'project',
        'add',
        project,
        '--landing',
        'branch',
      ],
    })

    const starts = []

    for (const titan of [
      source,
      target,
    ]) {
      const created = await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          'Use the shared pool',
          '--project',
          project,
        ],
      })
      starts.push(await titan.owner({
        args: [
          'task',
          'start',
          created.card.id,
        ],
      }))
    }

    const first = starts[0]!.agent.folder as string
    const second = starts[1]!.agent.folder as string
    const pool = join(
      process.env.OTHRYS_HOME!,
      'copies',
    )
    expect(first.startsWith(`${pool}/`)).toBe(true)
    expect(second.startsWith(`${pool}/`)).toBe(true)
    expect(second).not.toBe(first)
    expect((await source.agent({ cwd: first })).closed).toBe(false)
    expect(git({
      cwd: first,
      args: [
        'branch',
        '--show-current',
      ],
    })).not.toBe(git({
      cwd: second,
      args: [
        'branch',
        '--show-current',
      ],
    }))

    await source.owner({
      args: [
        'task',
        'copy',
        starts[0]!.task,
        'remove',
        '--safe',
      ],
    })
    await source.owner({
      args: [
        'task',
        'detach',
        starts[0]!.task,
      ],
    })
    const firstTask = (await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'First concurrent checkout',
        '--project',
        project,
      ],
    })).card.id as string
    const secondTask = (await target.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Second concurrent checkout',
        '--project',
        project,
      ],
    })).card.id as string
    const bin = source.folder({ name: 'paused-git' })
    const gate = await pauseGit({
      cwd: first,
      bin,
    })
    const pending = source.owner({
      args: [
        'task',
        'start',
        firstTask,
      ],
    })

    try {
      await Promise.race([
        gate.entered,
        pending.then(() => {
          throw new Error('The first reservation finished without pausing in Git')
        }),
      ])
      expect((await source.ownerRefused({
        args: [
          'task',
          'move',
          firstTask,
          '--to-titan',
          target.id,
        ],
      })).code).toBe('CONFLICT')
      expect((await source.task({ key: firstTask })).id).toBe(firstTask)
      const competing = (await target.owner({
        args: [
          'task',
          'start',
          secondTask,
        ],
      })).agent.folder as string
      expect(competing).not.toBe(first)
      writeFileSync(
        join(
          competing,
          'competing-work.txt',
        ),
        'Keep the other worker’s saved work',
      )
      gate.release()
      expect((await pending).agent.folder).toBe(first)
      expect(readFileSync(
        join(
          competing,
          'competing-work.txt',
        ),
        'utf8',
      )).toBe('Keep the other worker’s saved work')
      await source.owner({
        args: [
          'task',
          'move',
          firstTask,
          '--to-titan',
          target.id,
        ],
      })
      expect((await target.owner({
        args: [
          'task',
          'show',
          firstTask,
          '--full',
        ],
      })).task.agent.cwd).toBe(first)
      await target.owner({
        args: [
          'task',
          'copy',
          firstTask,
          'remove',
          '--safe',
        ],
      })
      await target.owner({
        args: [
          'task',
          'detach',
          firstTask,
        ],
      })
      const legacy = join(
        process.env.OTHRYS_HOME!,
        'titans',
        target.id,
        'copies',
        'retained-checkout',
      )
      mkdirSync(
        join(
          legacy,
          '..',
        ),
        { recursive: true },
      )
      git({
        cwd: project,
        args: [
          'worktree',
          'move',
          first,
          legacy,
        ],
      })
      const recordedPath = `${legacy}-recorded`
      linkCopyFolder(
        legacy,
        recordedPath,
        'dir',
      )
      await withWriter({
        titanId: target.id,
        fn: ({ writer }) => {
          const card = writer.state.cards[firstTask]!
          writer.append({
            event: {
              ...base({
                state: writer.state,
                cardId: firstTask,
                meta: {
                  actor: 'fixture',
                  at: new Date().toISOString(),
                },
              }),
              type: 'task.copy',
              data: {
                before: card.copy!,
                after: {
                  ...card.copy!,
                  path: recordedPath,
                },
              },
            },
          })
        },
      })
      expect((await target.ownerRefused({
        args: [
          'task',
          'start',
          firstTask,
        ],
      })).code).toBe('COPY_FAILED')
      unlinkCopyFolder(recordedPath)
      git({
        cwd: project,
        args: [
          'worktree',
          'move',
          legacy,
          recordedPath,
        ],
      })
      expect((await target.owner({
        args: [
          'task',
          'start',
          firstTask,
        ],
      })).agent.folder).toBe(recordedPath)
    } finally {
      gate.release()
      await Promise.allSettled([pending])
      await gate.close()
    }
  },
)

test(
  'a create behind a worker on the same project queues it, a start that fails leaves it queued, a start takes it out of the queue for a worker of its own, once detached it is not shown as never started, and a replayed create or queue keeps its answer after the worker leaves',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Lead',
        '--key',
        'lead',
        '--project',
        'shop',
      ],
    })
    const lead = await titan.owner({
      args: [
        'task',
        'start',
        'lead',
      ],
    })
    await titan.agent({ cwd: lead.agent.folder })
    expect(await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Follow',
        '--key',
        'follow',
        '--project',
        'shop',
        '--brief',
        'Follow the lead',
        '--behind',
        'lead',
      ],
    })).toMatchObject({ launch: 'queued' })

    const failedStarts = {
      NOT_FOUND: [
        '--level',
        'no-such-level',
      ],
    }

    for (const [
      code,
      flags,
    ] of Object.entries(failedStarts)) {
      expect(
        (await titan.ownerRefused({
          args: [
            'task',
            'start',
            'follow',
            ...flags,
          ],
        })).code,
        flags.join(' '),
      ).toBe(code)
    }

    expect((await titan.task({ key: 'follow' })).queue).toBeDefined()

    const started = await titan.owner({
      args: [
        'task',
        'start',
        'follow',
      ],
    })
    expect(started.unqueued).toContain('was queued behind worker')
    expect((await titan.task({ key: 'follow' })).queue).toBeUndefined()
    expect(started.agent.folder).not.toBe(lead.agent.folder)
    expect((await titan.agent({ cwd: started.agent.folder })).received[0]).toContain('Follow the lead')

    await titan.owner({
      args: [
        'task',
        'detach',
        'follow',
      ],
    })
    expect((await titan.task({ key: 'follow' })).worker).toBe('none')

    const second = [
      'task',
      'create',
      '--title',
      'Follow again',
      '--project',
      'shop',
      '--behind',
      'lead',
      '--event-id',
      'follow-again',
    ]
    expect(await titan.owner({ args: second })).toMatchObject({ launch: 'queued' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Wait for the lead',
        '--key',
        'wait',
        '--project',
        'shop',
      ],
    })
    const queueWait = [
      'task',
      'queue',
      'wait',
      '--behind',
      'lead',
      '--event-id',
      'queue-wait',
    ]
    await titan.owner({
      args: [
        'task',
        'hide',
        'wait',
      ],
    })
    const hiddenQueue = await titan.owner({
      args: [
        'task',
        'queue',
        'wait',
        '--behind',
        'lead',
      ],
    })
    expect(hiddenQueue.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('hidden task') }))
    expect((await titan.task({ key: 'wait' })).queue).toBeDefined()
    await titan.owner({
      args: [
        'task',
        'unqueue',
        'wait',
      ],
    })
    await titan.owner({ args: queueWait })
    expect((await titan.task({ key: 'wait' })).queue).toBeDefined()
    await titan.owner({
      args: [
        'task',
        'detach',
        'lead',
      ],
    })
    const sessions = othrys.claude.sessions.length
    expect(await titan.owner({ args: second })).toMatchObject({ launch: 'queued' })
    expect(othrys.claude.sessions).toHaveLength(sessions)
    const replayedQueue = await titan.owner({ args: queueWait })
    expect(replayedQueue.queued).toBeUndefined()
    expect(replayedQueue.duplicate).toBeDefined()
  },
)

test(
  'a merged pull request is information only: the task keeps its badge and stays open until Titan marks it done',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    await titan.chat({ text: 'Watch the shop' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Write the cart notes',
        '--key',
        'notes',
        '--project',
        'shop',
      ],
    })
    pullRequest({
      number: 8,
      state: 'open',
    })
    await titan.owner({
      args: [
        'link',
        'notes',
        '--url',
        'https://github.com/o/shop/pull/8',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Add the cart',
        '--key',
        'cart',
        '--project',
        'shop',
      ],
    })
    pullRequest({
      number: 7,
      state: 'open',
    })
    await titan.owner({
      args: [
        'link',
        'cart',
        '--url',
        'https://github.com/o/shop/pull/7',
      ],
    })
    const checkedCart = await until({
      what: 'the card to read the open pull request',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            'cart',
            '--full',
          ],
        })

        return task.links[0]?.checkedAt && task
      },
    })
    expect(checkedCart.links[0].state).toBe('open')
    expect(checkedCart.doneAt).toBeUndefined()

    pullRequest({
      number: 8,
      state: 'merged',
    })
    await until({
      what: 'the notes pull request to be recorded merged',
      check: async () => (await titan.owner({
        args: [
          'task',
          'show',
          'notes',
          '--full',
        ],
      })).task.links[0]?.state === 'merged',
    })
    pullRequest({
      number: 7,
      state: 'merged',
    })
    const merged = await until({
      what: 'the cart pull request to be recorded merged',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            'cart',
            '--full',
          ],
        })

        return task.links[0]?.state === 'merged' && task
      },
    })
    expect(merged.doneAt).toBeUndefined()
    expect(merged.agent).toBeUndefined()
    expect(merged.outcome).toBeUndefined()
    expect(merges({ number: 7 })).toBe(0)

    await titan.owner({
      args: [
        'outcome',
        'cart',
        'done',
        '--actor',
        'titan',
      ],
    })
    expect((await titan.task({ key: 'cart' })).status).toBe('done')
  },
)

const merges = ({ number }: { number: number }) => readFileSync(
  join(
    github,
    'calls.jsonl',
  ),
  'utf8',
).split('\n')
  .filter(line => line.includes('PUT') && line.includes(`/pulls/${number}/merge`)).length

test(
  'a saved refresh for a done task survives restart without another wake',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      name: 'refresh-once',
    })
    await titan.chat({ text: 'Watch the refresh' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Ship the refresh',
        '--key',
        'refresh',
        '--project',
        'refresh-once',
      ],
    })
    pullRequest({
      number: 31,
      state: 'merged',
    })
    const url = 'https://github.com/o/shop/pull/31'
    await titan.owner({
      args: [
        'link',
        'refresh',
        '--url',
        url,
      ],
    })
    const { id } = await titan.task({ key: 'refresh' })
    const refreshed = () => loadTitan({ titanId: titan.id }).state.cards[id]?.projectRefresh?.[url]
    const first = await until({
      what: 'the merged pull request to refresh its project',
      check: refreshed,
    })
    await titan.owner({
      args: [
        'outcome',
        'refresh',
        'done',
        '--actor',
        'titan',
      ],
    })

    const refreshWakes = () => othrys.claude.sessions.flatMap(session => session.received)
      .filter(text => text.includes(`othrys-task:${id}`) && text.includes('project refresh')).length
    const before = refreshWakes()

    await othrys.restart()
    await titan.chat({ text: 'Anything new after the restart?' })
    expect(refreshWakes()).toBe(before)
    expect(refreshed()).toEqual(first)
  },
)

test(
  'a merged pull request brings a clean project checkout up to date and leaves one with unsaved work as it is',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Ship the cart',
        '--key',
        'cart',
        '--project',
        project,
      ],
    })
    const { id } = await titan.task({ key: 'cart' })
    const head = () => git({
      cwd: project,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    const old = head()
    git({
      cwd: project,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Ship the cart',
      ],
    })
    const merged = head()
    git({
      cwd: project,
      args: [
        'push',
        '-q',
        'origin',
        'main',
      ],
    })
    git({
      cwd: project,
      args: [
        'reset',
        '-q',
        '--hard',
        old,
      ],
    })
    const draft = join(
      project,
      'README.md',
    )

    const merge = async ({ number }: { number: number }) => {
      pullRequest({
        number,
        state: 'merged',
      })
      const url = `https://github.com/o/shop/pull/${number}`
      await titan.owner({
        args: [
          'link',
          'cart',
          '--url',
          url,
        ],
      })

      return await until({
        what: `the refresh after ${url}`,
        check: () => loadTitan({ titanId: titan.id }).state.cards[id]?.projectRefresh?.[url],
      })
    }

    writeFileSync(
      draft,
      'unsaved\n',
    )
    expect(await merge({ number: 41 })).toMatchObject({
      state: 'needs-attention',
      reason: expect.stringContaining('uncommitted'),
    })
    expect(head()).toBe(old)
    expect(readFileSync(
      draft,
      'utf8',
    )).toBe('unsaved\n')

    git({
      cwd: project,
      args: [
        'checkout',
        '-q',
        '--',
        '.',
      ],
    })
    await merge({ number: 42 })
    expect(head()).toBe(merged)
  },
)

test(
  'a refresh waits for the one another server runs on the same project, and goes on when that server is killed',
  async ({ onTestFinished }) => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
      name: 'two-servers',
    })
    const otherProject = await createProject({
      titan,
      landing: 'pr',
      name: 'one-server',
    })
    const server = spawn(
      process.execPath,
      [
        '--conditions=source',
        '--input-type=module',
        '-e',
        [
          "import { refreshProject } from '#projects/refresh.ts'",
          'const complete = () => new Promise(resolve => {',
          "  process.once('message', resolve)",
          "  process.send('refreshed')",
          '})',
          "await refreshProject({ path: process.argv[1], url: '', merge: '', isPending: () => true, complete })",
        ].join('\n'),
        project,
      ],
      {
        stdio: [
          'ignore',
          'ignore',
          'inherit',
          'ipc',
        ],
      },
    )
    onTestFinished(() => {
      server.kill('SIGKILL')
    })
    await once(
      server,
      'message',
    )
    const inProject = ({ args }: { args: string[] }) => git({
      cwd: project,
      args,
    })
    const head = () => inProject({
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    const old = head()
    inProject({
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Merged meanwhile',
      ],
    })
    const merged = head()
    inProject({
      args: [
        'push',
        '-q',
        'origin',
        'main',
      ],
    })
    inProject({
      args: [
        'reset',
        '-q',
        '--hard',
        old,
      ],
    })

    const refresh = ({
      path,
      isPending = () => true,
    }: {
      path: string
      isPending?(): boolean
    }) => {
      const refreshed = Promise.withResolvers<ProjectRefresh>()
      void refreshProject({
        path,
        url: '',
        merge: '',
        isPending,
        complete: ({ result }) => refreshed.resolve(result),
      })

      return refreshed.promise
    }

    let hasLock = false
    const waiting = refresh({
      path: project,
      isPending: () => {
        hasLock = true

        return true
      },
    })
    expect(await refresh({ path: otherProject })).toMatchObject({ state: 'current' })
    expect(hasLock).toBe(false)

    server.kill('SIGKILL')
    expect(await waiting).toMatchObject({ state: 'advanced' })
    expect(head()).toBe(merged)
  },
)

test(
  'a transferred pull request keeps one canonical link and its aliases after restart',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    const number = '182'
    const oldUrl = `https://github.com/o/shop/pull/${number}`
    const url = `https://github.com/new-owner/renamed/pull/${number}`
    const file = join(
      github,
      'o',
      'shop',
      `${number}.json`,
    )
    const published = {
      state: 'open',
      title: 'Transferred cart',
      checks: '1 passed, 0 failed, 1 total',
    }
    writeRecord({
      file,
      content: JSON.stringify(published),
    })
    mkdirSync(
      join(
        github,
        'new-owner',
        'renamed',
      ),
      { recursive: true },
    )
    writeRecord({
      file: join(
        github,
        'new-owner',
        'renamed',
        `${number}.json`,
      ),
      content: JSON.stringify(published),
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Transferred cart',
        '--key',
        'transfer',
        '--project',
        'shop',
      ],
    })
    await titan.owner({
      args: [
        'link',
        'transfer',
        '--url',
        oldUrl,
      ],
    })
    const links = async () => (await linksOf({
      titan,
      key: 'transfer',
    })).map(link => link.url)

    const refreshTo = async ({ expected }: { expected: string }) => {
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          'transfer',
        ],
      })
      await until({
        what: `the link to become ${expected}`,
        check: async () => (await links()).join() === expected,
      })
    }

    writeRecord({
      file,
      content: JSON.stringify({
        ...published,
        url,
      }),
    })
    await refreshTo({ expected: url })
    await othrys.restart()
    await titan.owner({
      args: [
        'link',
        'transfer',
        '--url',
        oldUrl,
      ],
    })
    expect(await links()).toEqual([url])
    const events = readEvents({ titanId: titan.id })
    const redirected = events.find(event => event.type === 'card.linked' && event.data.before?.url === oldUrl && event.data.after?.url === url)

    if (!redirected) {
      throw new Error('The URL replacement was not recorded')
    }

    expect((await titan.ownerRefused({
      args: [
        'undo',
        redirected.id,
      ],
    })).code).toBe('NOT_UNDOABLE')
    writeRecord({
      file,
      content: JSON.stringify(published),
    })
    writeRecord({
      file: join(
        github,
        'new-owner',
        'renamed',
        `${number}.json`,
      ),
      content: JSON.stringify({
        ...published,
        url: oldUrl,
      }),
    })
    await refreshTo({ expected: oldUrl })

    await titan.owner({
      args: [
        'link',
        'transfer',
        '--url',
        url,
      ],
    })
    expect(await links()).toEqual([oldUrl])
  },
)

const commandBefore = ({
  name,
  real,
  script,
}: {
  name: string
  real: string
  script({ folder }: { folder: string }): string
}) => {
  const folder = mkdtempSync(join(
    process.env.TMPDIR!,
    `before-${name}-`,
  ))
  const path = join(
    folder,
    name,
  )
  writeFileSync(
    path,
    `#!/bin/sh\n${script({ folder })}\nexec ${real} "$@"\n`,
    { mode: 0o755 },
  )

  return {
    folder,
    path,
  }
}

test(
  'a merge reads all evidence at the same time and answers while the project still refreshes',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      name: 'quick-merge',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Merge quickly',
        '--key',
        'quick-merge',
        '--project',
        'quick-merge',
      ],
    })
    pullRequest({
      number: 51,
      state: 'open',
    })
    const url = 'https://github.com/o/shop/pull/51'
    await titan.owner({
      args: [
        'link',
        'quick-merge',
        '--url',
        url,
      ],
    })
    const gh = commandBefore({
      name: 'gh',
      real: `${process.execPath} ${process.env.OTHRYS_GH}`,
      script: ({ folder }) => `
case "$*" in
  */rules/branches/*) question=rules ;;
  */check-runs*) question=runs ;;
  */statuses*) question=statuses ;;
  *) question= ;;
esac
if [ -n "$question" ]; then
  touch ${folder}/$question
  tries=0
  until [ -e ${folder}/rules ] && [ -e ${folder}/runs ] && [ -e ${folder}/statuses ]; do
    tries=$((tries + 1))
    [ $tries -lt 100 ] || { echo "$question was asked alone" >&2; exit 1; }
    sleep 0.05
  done
fi`,
    })
    const git = commandBefore({
      name: 'git',
      real: execFileSync(
        'sh',
        [
          '-c',
          'command -v git',
        ],
        { encoding: 'utf8' },
      ).trim(),
      script: ({ folder }) => `
case "$*" in
  *ls-remote*) until [ -e ${folder}/release ]; do sleep 0.05; done ;;
esac`,
    })
    const {
      OTHRYS_GH: usualGh,
      PATH: usualPath,
    } = process.env
    process.env.OTHRYS_GH = gh.path
    process.env.PATH = `${git.folder}:${usualPath}`
    const release = () => writeFileSync(
      join(
        git.folder,
        'release',
      ),
      '',
    )
    onTestFinished(() => {
      release()
      process.env.OTHRYS_GH = usualGh
      process.env.PATH = usualPath
    })
    const { id } = await titan.task({ key: 'quick-merge' })
    const refreshed = () => loadTitan({ titanId: titan.id }).state.cards[id]?.projectRefresh?.[url]

    const answer = await titan.owner({
      args: [
        'task',
        'merge',
        'quick-merge',
        '--url',
        url,
      ],
    })
    expect(answer.merge).toBe('merged')
    expect(JSON.stringify(answer.notices ?? [])).not.toContain('unreadable')
    expect(refreshed()).toBeUndefined()

    release()
    await until({
      what: 'the project to refresh behind the answer',
      check: refreshed,
    })
  },
)

test(
  'Titan submits a merge with red checks, shows the facts, and submits once after restart',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Add the cart',
        '--key',
        'gate',
        '--project',
        'shop',
      ],
    })
    const url = 'https://github.com/o/shop/pull/21'
    const publish = ({
      checks,
      mergeBehavior,
    }: {
      checks: string
      mergeBehavior?: string
    }) => writeRecord({
      file: join(
        github,
        'o',
        'shop',
        '21.json',
      ),
      content: JSON.stringify({
        state: 'open',
        title: 'Add the cart',
        head: 'c'.repeat(40),
        checks,
        mergeBehavior,
      }),
    })
    publish({
      checks: '0 passed, 1 failed, 1 total',
      mergeBehavior: 'queued',
    })
    await titan.owner({
      args: [
        'link',
        'gate',
        '--url',
        url,
      ],
    })
    await workerLine({
      titan,
      key: 'gate',
      line: 'done: Implementation ready for review',
    })
    const session = await titan.chat({ text: 'Review the open pull requests.' })
    const asTitan = titan.as({ session })
    const merge = [
      'task',
      'merge',
      'gate',
      '--url',
      url,
    ]

    publish({
      checks: '0 passed, 1 failed, 1 total',
      mergeBehavior: 'rejected',
    })

    for (const time of [
      'first',
      'second',
    ]) {
      const refused = await asTitan.refused({
        args: [
          ...merge,
          '--event-id',
          'rejected-merge',
        ],
      })
      expect(
        refused.error,
        time,
      ).toContain('GitHub rejected the merge')
    }

    const rejected = await titan.owner({
      args: [
        'task',
        'show',
        'gate',
        '--full',
      ],
    })
    const rejectedLink = rejected.task.links.find((entry: { url: string }) => entry.url === url)
    expect(rejectedLink.mergeAttempt ?? null).toBeNull()
    publish({
      checks: '0 passed, 1 failed, 1 total',
      mergeBehavior: 'queued',
    })
    const submitted = await asTitan.run({
      args: [
        ...merge,
        '--event-id',
        'corrected-merge',
      ],
    })
    const notices = submitted.notices.map((notice: { reason: string }) => notice.reason).join('\n')
    expect(notices).toContain('red')
    expect([
      'queued',
      'unknown',
    ]).toContain(submitted.merge)
    expect(merges({ number: 21 })).toBe(3)

    await othrys.restart()
    await asTitan.run({ args: merge })
    expect(merges({ number: 21 })).toBe(3)
  },
)

test(
  'a pull request closed without merging wakes Titan, and a streak of failed reads leaves one card notice that a good read lifts',
  async () => {
    await othrys.restart({ followDelay: 10 })
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the pull requests' })
    const url = ({ number }: { number: number }) => `https://github.com/o/shop/pull/${number}`
    const publish = ({
      number,
      state = 'open',
      unreadable = false,
    }: {
      number: number
      state?: 'open' | 'closed' | 'missing' | 'unknown'
      unreadable?: boolean
    }) => writeRecord({
      file: join(
        github,
        'o',
        'shop',
        `${number}.json`,
      ),
      content: JSON.stringify({
        state,
        title: 'Try the cart',
        checks: '0 passed, 0 failed, 1 total',
        unreadable,
      }),
    })
    const show = async ({ key }: { key: string }) => (await titan.owner({
      args: [
        'task',
        'show',
        key,
        '--full',
      ],
    })).task
    const refresh = ({ key }: { key: string }) => titan.owner({
      args: [
        'task',
        'refresh-links',
        key,
      ],
    })

    for (const [
      key,
      number,
    ] of [
        [
          'closing',
          71,
        ],
        [
          'flaky',
          72,
        ],
      ] as const) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Try the ${key} cart`,
          '--key',
          key,
        ],
      })
      publish({ number })
      await titan.owner({
        args: [
          'link',
          key,
          '--url',
          url({ number }),
        ],
      })
      await until({
        what: `the ${key} pull request’s first read`,
        check: async () => (await show({ key })).links[0]?.state === 'open',
      })
    }

    publish({
      number: 71,
      state: 'closed',
    })
    await refresh({ key: 'closing' })
    await until({
      what: 'Titan to be woken for the pull request closed without merging',
      check: () => session.received.some(text => text.includes(`closed: ${url({ number: 71 })} without merging`)),
    })

    const failedReads = () => readFileSync(
      join(
        github,
        'failed-reads.jsonl',
      ),
      'utf8',
    ).split('\n')
      .filter(line => line.includes('statusCheckRollup') && line.includes('"number=72"')).length
    const notices = async () => (await show({ key: 'flaky' })).links.flatMap((link: {
      url: string
      unread?: object
    }) => link.unread ? [
      {
        url: link.url,
        ...link.unread,
      },
    ] : [])

    publish({
      number: 72,
      unreadable: true,
    })
    const noticeAfterReads = ({
      number,
      reason,
    }: {
      number: number
      reason: string
    }) => until({
      what: `a notice that ${url({ number })} ${reason}`,
      check: async () => (await notices()).find((notice: {
        url: string
        reason: string
      }) => notice.url === url({ number }) && notice.reason.includes(reason)),
    })
    const unread = await noticeAfterReads({
      number: 72,
      reason: 'GitHub is signed out',
    })
    expect(unread).toMatchObject({ clear: 'gh auth login' })
    expect(failedReads()).toBeGreaterThanOrEqual(3)
    expect(await notices()).toEqual([unread])

    publish({ number: 720 })
    await titan.owner({
      args: [
        'link',
        'flaky',
        '--url',
        url({ number: 720 }),
      ],
    })
    await until({
      what: 'the second pull request’s first read',
      check: async () => (await show({ key: 'flaky' })).links.some((link: {
        url: string
        state?: string
      }) =>
        link.url === url({ number: 720 }) && link.state === 'open'),
    })
    publish({
      number: 720,
      state: 'unknown',
    })
    const otherNotice = await noticeAfterReads({
      number: 720,
      reason: 'GitHub can’t be reached, trying again',
    })
    expect(otherNotice).toMatchObject({ clear: '' })
    expect(await notices()).toEqual([
      unread,
      otherNotice,
    ])

    publish({
      number: 72,
      state: 'missing',
    })
    const stopped = await noticeAfterReads({
      number: 72,
      reason: 'GitHub has no pull request at this link',
    })
    expect(stopped.since).toBe(unread.since)
    expect(await notices()).toEqual([
      stopped,
      otherNotice,
    ])

    publish({ number: 72 })
    await refresh({ key: 'flaky' })
    await until({
      what: 'a good read to lift the notice',
      check: async () => {
        const task = await show({ key: 'flaky' })
        const link = task.links.find((link: { url: string }) => link.url === url({ number: 72 }))

        return link && link.unread === undefined
      },
    })
    expect(await notices()).toEqual([otherNotice])
  },
)

test(
  'historical PR merges stay quiet while merges after linking wake Titan once',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    const session = await titan.chat({ text: 'Follow the cart pull requests.' })
    await until({
      what: 'the initial turn to finish',
      check: () => session.answered === 1,
    })
    const scenarios = [
      {
        key: 'historical',
        number: 81,
        initial: 'merged',
        mergedAt: '2000-01-01T00:00:00Z',
        wakes: 0,
      },
      {
        key: 'followed',
        number: 82,
        initial: 'open',
        mergedAt: '2099-01-01T00:00:00Z',
        wakes: 1,
      },
      {
        key: 'first-read',
        number: 83,
        initial: 'merged',
        mergedAt: '2099-01-01T00:00:00Z',
        wakes: 1,
      },
    ] as const

    for (const scenario of scenarios) {
      const url = `https://github.com/o/shop/pull/${scenario.number}`
      const publish = ({
        state,
        mergedAt = scenario.mergedAt,
      }: {
        state: 'open' | 'merged'
        mergedAt?: string
      }) => writeRecord({
        file: join(
          github,
          'o',
          'shop',
          `${scenario.number}.json`,
        ),
        content: JSON.stringify({
          state,
          mergedAt,
          title: 'Ship the cart',
          head: 'e'.repeat(40),
        }),
      })
      publish({ state: scenario.initial })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          scenario.key,
          '--key',
          scenario.key,
          '--project',
          'shop',
        ],
      })
      await workerLine({
        titan,
        key: scenario.key,
        line: `link: ${url} Cart pull request`,
      })

      const link = async (): Promise<Link | undefined> => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            scenario.key,
            '--full',
          ],
        })

        return task.links.find((item: Link) => item.url === url)
      }

      await until({
        what: 'the initial PR observation',
        check: async () => (await link())?.state === scenario.initial,
      })
      let mergedAt: string = scenario.mergedAt

      if (scenario.initial === 'open') {
        const linkedAt = (await link())?.linkedAt

        if (!linkedAt) {
          throw new Error('The followed pull request has no attachment time')
        }

        mergedAt = linkedAt.replace(
          /\.\d{3}Z$/,
          'Z',
        )
      }

      publish({
        state: 'merged',
        mergedAt,
      })
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          scenario.key,
        ],
      })
      await until({
        what: 'the merged card state',
        check: async () => (await link())?.state === 'merged',
      })
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          scenario.key,
        ],
      })
    }

    await until({
      what: 'Titan to receive the new merges',
      check: () => scenarios.filter(item => item.wakes).every(item => session.received.some(text => text.includes(`merged: https://github.com/o/shop/pull/${item.number}`))),
    })

    for (const scenario of scenarios) {
      const detail = `merged: https://github.com/o/shop/pull/${scenario.number}`
      const items=(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .filter(note=>note.wake?.kind==='merged' && note.text.includes(detail))
      expect(items).toHaveLength(scenario.wakes)
    }
  },
)

test(
  'a merge Titan asked for confirms without waking Titan, while a merge made outside Othrys wakes it',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'pr',
      remote: 'https://github.com/o/shop.git',
    })
    const pulls = {
      own: 51,
      outside: 52,
    }
    const url = ({ key }: { key: keyof typeof pulls }) => `https://github.com/o/shop/pull/${pulls[key]}`
    const publish = ({
      key,
      state,
    }: {
      key: keyof typeof pulls
      state: 'open' | 'merged'
    }) => writeRecord({
      file: join(
        github,
        'o',
        'shop',
        `${pulls[key]}.json`,
      ),
      content: JSON.stringify({
        state,
        title: 'Ship the cart',
        head: 'e'.repeat(40),
        checks: '1 passed, 0 failed, 1 total',
        mergeBehavior: 'queued',
      }),
    })

    const linkState = async ({ key }: { key: keyof typeof pulls }) => {
      const { id } = await titan.task({ key })

      const { links } = loadTitan({ titanId: titan.id }).state.cards[id]!

      return links.find(link => link.url === url({ key }))
    }

    for (const key of [
      'own',
      'outside',
    ] as const) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Ship the ${key} merge`,
          '--key',
          key,
          '--project',
          'shop',
        ],
      })
      publish({
        key,
        state: 'open',
      })
      await titan.owner({
        args: [
          'link',
          key,
          '--url',
          url({ key }),
        ],
      })
    }

    const session = await titan.chat({ text: 'Merge the cart pull request.' })
    await until({
      what: 'the first turn to finish',
      check: () => session.answered === 1,
    })
    const submitted = await titan.as({ session }).run({
      args: [
        'task',
        'merge',
        'own',
        '--url',
        url({ key: 'own' }),
      ],
    })
    expect([
      'queued',
      'unknown',
    ]).toContain(submitted.merge)

    for (const key of [
      'own',
      'outside',
    ] as const) {
      publish({
        key,
        state: 'merged',
      })
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          key,
        ],
      })
      await until({
        what: `the ${key} pull request to read as merged`,
        check: async () => (await linkState({ key }))?.state === 'merged',
      })
    }

    await until({
      what: 'Titan to be woken for the merge made outside Othrys',
      check: () => session.received.some(text => text.includes(`merged: ${url({ key: 'outside' })}`)),
    })
    expect(session.received.some(text => text.includes(`merged: ${url({ key: 'own' })}`))).toBe(false)
  },
)

test(
  'a pull request with conflicts or requested changes tells its worker, and wakes Titan only when no worker watches it',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the reviews' })
    const url = ({ number }: { number: number }) => `https://github.com/o/shop/pull/${number}`
    const publish = ({
      number,
      conflicts = false,
      comments = 0,
      checks = '1 passed, 0 failed, 1 total',
      reviews = [],
      reviewsError = false,
    }: {
      number: number
      conflicts?: boolean | null
      comments?: number
      checks?: string
      reviewsError?: boolean
      reviews?: {
        user: string
        state: string
        at: string
      }[]
    }) => writeRecord({
      file: join(
        github,
        'o',
        'shop',
        `${number}.json`,
      ),
      content: JSON.stringify({
        state: 'open',
        title: 'Review the cart',
        checks,
        conflicts,
        reviews,
        reviewsError,
        comments,
      }),
    })
    const reviews = [
      {
        user: 'author',
        state: 'CHANGES_REQUESTED',
        at: '2026-01-01T00:00:00Z',
      },
      {
        user: 'later',
        state: 'CHANGES_REQUESTED',
        at: '2026-01-01T00:01:00Z',
      },
      {
        user: 'later',
        state: 'APPROVED',
        at: '2026-01-01T00:02:00Z',
      },
      {
        user: 'reviewer',
        state: 'CHANGES_REQUESTED',
        at: '2026-01-01T00:03:00Z',
      },
      {
        user: 'reviewer',
        state: 'COMMENTED',
        at: '2026-01-01T00:04:00Z',
      },
    ]
    const linkOf = async ({ key }: { key: string }) => (await titan.owner({
      args: [
        'task',
        'show',
        key,
        '--full',
      ],
    })).task.links[0]
    const refresh = async ({ key }: { key: string }) => titan.owner({
      args: [
        'task',
        'refresh-links',
        key,
      ],
    })

    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Review the watched cart',
        '--key',
        'watched',
        '--brief',
        'Review the cart',
        '--harness',
        'claude',
      ],
    })
    const watchedId = (await titan.task({ key: 'watched' })).id as string
    const worker = await titan.agent({
      cwd: realpathSync(join(
        process.env.OTHRYS_HOME!,
        'runtime',
        'tasks',
        watchedId,
        'scratch',
      )),
    })
    await until({
      what: 'the watched worker’s first turn',
      check: () => worker.answered === 1,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Review the unwatched cart',
        '--key',
        'unwatched',
      ],
    })

    for (const [
      key,
      number,
    ] of [
        [
          'watched',
          61,
        ],
        [
          'unwatched',
          62,
        ],
      ] as const) {
      publish({
        number,
        conflicts: key === 'unwatched',
        comments: reviews.length,
      })
      await titan.owner({
        args: [
          'link',
          key,
          '--url',
          url({ number }),
        ],
      })
      await until({
        what: `the ${key} pull request’s first read`,
        check: async () => (await linkOf({ key }))?.changesRequested,
      })

      if (key === 'watched') {
        publish({
          number,
          conflicts: true,
          comments: 1,
          checks: '0 passed, 1 failed, 1 total',
          reviews,
          reviewsError: true,
        })
        await refresh({ key })
        await until({
          what: 'the conflict to be stored while the reviews endpoint fails',
          check: async () => (await linkOf({ key }))?.conflicts === true,
        })
        expect((await linkOf({ key })).changesRequested).toEqual([])
        expect((await linkOf({ key })).checks).toBe('0 passed, 1 failed, 1 total')
        expect((await linkOf({ key })).comments).toBe(1 + reviews.length)
      } else {
        expect((await linkOf({ key })).conflicts).toBe(true)
      }

      publish({
        number,
        conflicts: key === 'watched' ? null : true,
        comments: key === 'watched' ? 1 : 0,
        reviews,
      })
      await refresh({ key })
      await until({
        what: `the ${key} pull request to read the change request`,
        check: async () => (await linkOf({ key }))?.changesRequested?.length > 0,
      })
      expect((await linkOf({ key })).changesRequested).toEqual(['reviewer'])
      expect((await linkOf({ key })).conflicts).toBe(true)
    }

    await until({
      what: 'the watched worker to hear about the conflicts and the change request',
      check: () => worker.received.some(text => text.includes(`${url({ number: 61 })} has conflicts with \`main\``))
        && worker.received.some(text => text.includes(`Checks failed on ${url({ number: 61 })}`))
        && worker.received.some(text => text.includes(`Changes requested by reviewer on ${url({ number: 61 })}.`)),
    })
    await until({
      what: 'Titan to be woken for the unwatched pull request',
      check: () => session.received.some(text => text.includes(`conflicts: ${url({ number: 62 })} conflicts with its base branch`))
        && session.received.some(text => text.includes(`changes requested: by reviewer on ${url({ number: 62 })}`)),
    })
    const titanHeard = session.received.join('\n')
    expect(titanHeard).not.toContain(`conflicts: ${url({ number: 61 })}`)
    expect(titanHeard).not.toContain(`on ${url({ number: 61 })}, and no worker watches it`)

    publish({
      number: 61,
      comments: 1,
      reviews: reviews.map(review => review.user === 'reviewer' && review.state === 'CHANGES_REQUESTED'
        ? {
          ...review,
          state: 'DISMISSED',
        }
        : review),
    })
    await refresh({ key: 'watched' })
    await until({
      what: 'the resolved conflict and dismissed review to clear without a new comment',
      check: async () => {
        const link = await linkOf({ key: 'watched' })

        return link?.conflicts === false && link.changesRequested?.length === 0
      },
    })
  },
)

test(
  'a worker hears that the checks of its push finished, and nothing while none has run yet',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'pushed' })
    const url = 'https://github.com/o/shop/pull/63'

    const publish = ({ checks }: { checks: string }) => writeRecord({
      file: join(
        github,
        'o/shop/63.json',
      ),
      content: JSON.stringify({
        state: 'open',
        checks,
      }),
    })

    const seen = async ({ checks }: { checks: string }) => {
      publish({ checks })
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          'pushed',
        ],
      })
      await until({
        what: `Othrys to read "${checks}"`,
        check: async () => (await titan.owner({
          args: [
            'task',
            'show',
            'pushed',
            '--full',
          ],
        })).task.links[0]?.checks === checks,
      })
    }

    publish({ checks: '3 passed, 0 failed, 3 total' })
    await titan.owner({
      args: [
        'link',
        'pushed',
        '--url',
        url,
      ],
    })

    for (const checks of [
      '3 passed, 0 failed, 3 total',
      '0 passed, 0 failed',
      '0 passed, 0 failed, 1 skipped, 1 total',
      '0 passed, 0 failed, 1 skipped, 4 total',
      '3 passed, 0 failed, 1 skipped, 4 total',
    ]) {
      await seen({ checks })
    }

    const heard = () => worker.received.filter(text => text.includes('Checks finished on'))
    await until({
      what: 'the worker to hear that the checks finished',
      check: () => heard().some(text => text.includes(`${url}: 3 passed, 0 failed, 1 skipped, 4 total`)),
    })
    expect(heard()).toHaveLength(1)
  },
)

test(
  'a worker hears once that its checks were cancelled, nothing while a newer run takes over, and that they failed when a job ran out of time, and Titan is woken when no worker watches',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the runs' })
    const { worker } = await titan.startTask({ key: 'cancelled-run' })
    const url = 'https://github.com/o/shop/pull/67'
    const stopped = 'The run was canceled by @someone.'
    const outOfTime = 'The job has exceeded the maximum execution time of 30m0s'

    const publish = ({
      number = 67,
      run,
      note = stopped,
      ...answer
    }: {
      number?: number
      run: number
      note?: string
      runs?: number[]
      title?: string
    }) => writeRecord({
      file: join(
        github,
        `o/shop/${number}.json`,
      ),
      content: JSON.stringify({
        state: 'open',
        checks: '1 passed, 0 failed, 2 cancelled, 3 total',
        cancelled: [
          1,
          2,
        ].map(check => ({
          check: run * 10 + check,
          run,
          note,
        })),
        runs: [run],
        ...answer,
      }),
    })
    const linkOf = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'cancelled-run',
        '--full',
      ],
    })).task.links[0]
    const refresh = () => titan.owner({
      args: [
        'task',
        'refresh-links',
        'cancelled-run',
      ],
    })
    const heard = ({ words }: { words: string }) =>
      worker.received.filter(text => text.includes(words))

    publish({
      run: 71,
      runs: [
        71,
        72,
      ],
    })
    await titan.owner({
      args: [
        'link',
        'cancelled-run',
        '--url',
        url,
      ],
    })
    await refresh()
    await expect.poll(async () => (await linkOf())?.checks).toBe('1 passed, 0 failed, 1 total')
    expect(heard({ words: 'were cancelled' })).toEqual([])

    publish({ run: 72 })
    await refresh()
    await expect.poll(async () => (await linkOf()).checks).toBe('1 passed, 0 failed, 2 cancelled, 3 total')
    await expect.poll(() => heard({ words: `The checks on ${url} were cancelled` })).toHaveLength(1)
    expect(heard({ words: 'gh-axi run rerun 72 --repo o/shop' })).toHaveLength(1)

    publish({
      run: 72,
      title: 'Read again',
    })
    await refresh()
    await expect.poll(async () => (await linkOf()).title).toBe('Read again')
    expect(heard({ words: 'were cancelled' })).toHaveLength(1)
    expect(heard({ words: 'Checks failed' })).toEqual([])

    publish({
      run: 73,
      note: outOfTime,
    })
    await refresh()
    await expect.poll(async () => (await linkOf()).checks).toBe('1 passed, 2 failed, 3 total')
    await expect.poll(() => heard({ words: `Checks failed on ${url}` })).toHaveLength(1)
    expect(heard({ words: 'were cancelled' })).toHaveLength(1)

    publish({
      number: 68,
      run: 81,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Nobody works on this',
        '--key',
        'unwatched-run',
      ],
    })
    await titan.owner({
      args: [
        'link',
        'unwatched-run',
        '--url',
        'https://github.com/o/shop/pull/68',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        'unwatched-run',
      ],
    })
    await until({
      what: 'Titan to hear of the cancelled checks no worker watches',
      check: () => session.received.some(text => text.includes('pull/68 cancelled (1 passed, 0 failed, 2 cancelled, 3 total), and no worker watches it')),
    })
    expect(session.received.join('\n')).not.toContain(`${url} cancelled`)
  },
)

test(
  'merge confirmation reads after a write independently of an older pending PR read',
  async () => {
    const file = join(
      github,
      'o',
      'shop',
      '23.json',
    )
    const gate = join(
      github,
      'pull-read-gate.json',
    )
    const route = '/repos/o/shop/pulls/23'
    writeRecord({
      file,
      content: JSON.stringify({ state: 'open' }),
    })
    writeRecord({
      file: gate,
      content: JSON.stringify({ route }),
    })
    const earlier = githubApi({ args: [route] })

    try {
      await until({
        what: 'the earlier PR read to capture the open state',
        check: () => existsSync(`${gate}.ready`),
      })
      writeRecord({
        file,
        content: JSON.stringify({ state: 'merged' }),
      })
      const confirmation = pullRequestMergeOutcome({ url: 'https://github.com/o/shop/pull/23' })
      rmSync(gate)
      expect((await confirmation).outcome).toBe('merged')
      expect((await earlier as { merged: boolean }).merged).toBe(false)
    } finally {
      rmSync(
        gate,
        { force: true },
      )
      await earlier
    }
  },
)

test(
  'a finished card hears nothing about its pull request and wakes Titan for nothing until it is reopened',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Watch the finished cart' })
    const url = 'https://github.com/o/shop/pull/63'
    const publish = ({
      checks,
      state = 'open',
    }: {
      checks: string
      state?: string
    }) => writeRecord({
      file: join(
        github,
        'o',
        'shop',
        '63.json',
      ),
      content: JSON.stringify({
        state,
        title: 'Finish the cart',
        checks,
        conflicts: false,
        reviews: [],
        reviewsError: false,
        comments: 0,
      }),
    })
    const link = async () => (await titan.owner({
      args: [
        'task',
        'show',
        'finished',
        '--full',
      ],
    })).task.links[0]

    const refreshed = async ({
      checks,
      state = 'open',
    }: {
      checks: string
      state?: string
    }) => {
      publish({
        checks,
        state,
      })
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          'finished',
        ],
      })
      await until({
        what: 'the pull request change to be read',
        check: async () => {
          const current = await link()

          return current?.checks === checks && current.state === state
        },
      })
    }

    const outcome = ({ args }: { args: string[] }) => titan.owner({
      args: [
        'outcome',
        'finished',
        ...args,
      ],
    })

    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Finish the cart',
        '--key',
        'finished',
        '--brief',
        'Finish the cart',
        '--harness',
        'claude',
      ],
    })
    const id = (await titan.task({ key: 'finished' })).id as string
    const items = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .filter(note => note.report && note.task === id && note.wake && [
        'checks',
        'closed',
      ].includes(note.wake.kind))
    const notices = () => (loadTitan({ titanId: titan.id }).state.cards[id]?.replies ?? [])
      .filter(receipt => receipt.id.startsWith('follow:'))
    publish({ checks: '1 passed, 0 failed, 1 total' })
    await titan.owner({
      args: [
        'link',
        'finished',
        '--url',
        url,
      ],
    })
    await until({
      what: 'the first read of the pull request',
      check: async () => (await link())?.checks === '1 passed, 0 failed, 1 total',
    })

    await outcome({
      args: [
        'done',
        '--actor',
        'titan',
      ],
    })
    await refreshed({ checks: '0 passed, 1 failed, 1 total' })
    expect(items()).toEqual([])
    expect(notices()).toEqual([])

    await outcome({ args: ['--clear'] })
    await refreshed({ checks: '0 passed, 2 failed, 2 total' })
    await until({
      what: 'the reopened card\'s worker to be told about its failing checks',
      check: () => notices().length > 0,
    })
    expect(notices()).toHaveLength(1)
    expect(items().map(note => note.wake?.kind)).toEqual(['checks'])

    await outcome({
      args: [
        'cancelled',
        '--actor',
        'titan',
      ],
    })
    await refreshed({
      checks: '0 passed, 2 failed, 2 total',
      state: 'closed',
    })
    expect(items()).toEqual([])
  },
)

test(
  'Titan submits private-repository merges with unreadable or failing evidence and records each gap',
  async () => {
    const repo = 'private'
    const rulesError = 'error: "Insufficient permissions for this action"\ncode: FORBIDDEN'
    const titan = await othrys.titan()
    const folder = join(
      github,
      'o',
      repo,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    await createProject({
      titan,
      landing: 'pr',
      remote: `https://github.com/o/${repo}.git`,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Fix private merge',
        '--key',
        'private',
        '--project',
        'shop',
      ],
    })
    const head = 'd'.repeat(40)
    const url = `https://github.com/o/${repo}/pull/22`
    writeRecord({
      file: join(
        folder,
        '22.json',
      ),
      content: JSON.stringify({
        state: 'open',
        head,
        checks: '1 passed, 0 failed, 1 total',
      }),
    })
    const evidenceFile = join(
      folder,
      'evidence.json',
    )
    const classicRule = {
      requiresStatusChecks: true,
      requiredStatusChecks: [
        {
          context: 'ci',
          app: { databaseId: 42 },
        },
      ],
    }
    const run = {
      name: 'ci',
      head_sha: head,
      app: { id: 42 },
      status: 'completed',
      conclusion: 'success',
    }
    const publish = ({
      error = rulesError,
      check = run,
      classic = classicRule,
      rules = [],
    }: {
      error?: string
      check?: typeof run
      classic?: unknown
      rules?: unknown
    } = {}) => writeRecord({
      file: evidenceFile,
      content: JSON.stringify({
        rulesError: error,
        classicRule: classic,
        checkRuns: [check],
        rules,
      }),
    })
    publish()
    await titan.owner({
      args: [
        'link',
        'private',
        '--url',
        url,
      ],
    })
    const session = await titan.chat({ text: 'Review the private repository pull request.' })
    const asTitan = titan.as({ session })
    const merge = [
      'task',
      'merge',
      'private',
      '--url',
      url,
    ]
    const cases = [
      {
        evidence: {
          classic: null,
          check: {
            ...run,
            conclusion: 'failure',
          },
        },
        reason: 'check is not green',
      },
      {
        evidence: {
          check: {
            ...run,
            status: 'in_progress',
            conclusion: '',
          },
        },
        reason: 'check still running',
      },
      {
        evidence: {
          check: {
            ...run,
            app: { id: 43 },
          },
        },
        reason: 'missing required check',
      },
      {
        evidence: { error: 'error: HTTP 500: server error' },
        reason: 'branch rules unreadable',
      },
      {
        evidence: { classic: {} },
        reason: 'classic protection unreadable',
      },
    ]

    for (const sample of cases) {
      writeRecord({
        file: join(
          folder,
          '22.json',
        ),
        content: JSON.stringify({
          state: 'open',
          head,
          checks: '1 passed, 0 failed, 1 total',
          mergeBehavior: 'queued',
        }),
      })
      publish(sample.evidence)
      await titan.owner({
        args: [
          'link',
          'private',
          '--url',
          url,
          '--remove',
        ],
      })
      await titan.owner({
        args: [
          'link',
          'private',
          '--url',
          url,
        ],
      })
      const submittedBefore = merges({ number: 22 })
      const result = await asTitan.run({ args: merge })
      expect(result.merge).toBe('queued')
      expect(merges({ number: 22 }) - submittedBefore).toBe(1)
      const reason = expect.stringContaining(sample.reason)
      const expectedNotice = expect.objectContaining({ reason })
      expect(result.notices).toEqual(expect.arrayContaining([expectedNotice]))
      expect((await titan.task({ key: 'private' })).notices).toBeDefined()
    }

    writeRecord({
      file: join(
        folder,
        '22.json',
      ),
      content: JSON.stringify({
        state: 'open',
        head,
        checks: '1 passed, 0 failed, 1 total',
      }),
    })
    publish({ classic: null })
    await titan.owner({
      args: [
        'link',
        'private',
        '--url',
        url,
        '--remove',
      ],
    })
    await titan.owner({
      args: [
        'link',
        'private',
        '--url',
        url,
      ],
    })
    const result = await asTitan.run({ args: merge })
    expect(result).toMatchObject({
      merge: 'merged',
      head,
    })
    expect(result.notices ?? []).toEqual([])
    const calls = readFileSync(
      join(
        github,
        'calls.jsonl',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line) as string[])
    const submissions = calls.filter(args => args.includes('PUT') && args.includes(`/repos/o/${repo}/pulls/22/merge`))
    expect(submissions).toHaveLength(cases.length + 1)
    expect(submissions[0]).toContain(`sha=${head}`)
  },
)

const restCalls = ({ path }: { path: string }) => readFileSync(
  join(
    github,
    'rest-calls.jsonl',
  ),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line) as {
    path: string
    status: number
  })
  .filter(call => call.path.includes(path))
  .map(call => call.status)

const linkedPullRequest = async ({
  titan,
  number,
  pullRequest,
}: {
  titan: Titan
  number: number
  pullRequest: object
}) => {
  const url = `https://github.com/o/shop/pull/${number}`
  const file = join(
    github,
    'o/shop',
    `${number}.json`,
  )
  writeRecord({
    file,
    content: JSON.stringify(pullRequest),
  })
  await createProject({
    titan,
    landing: 'pr',
    remote: 'https://github.com/o/shop.git',
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      'Fix the cart',
      '--key',
      'cart',
      '--project',
      'shop',
    ],
  })
  await titan.owner({
    args: [
      'link',
      'cart',
      '--url',
      url,
    ],
  })

  return {
    file,
    merge: [
      'task',
      'merge',
      'cart',
      '--url',
      url,
    ],
  }
}

test(
  'a robot that reports a preview on a pull request wakes nobody, while a person\'s comment and a robot\'s review reach the worker',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'preview',
      harness: 'claude',
    })
    const url = 'https://github.com/o/shop/pull/241'
    const publish = ({ ...changed }: Record<string, unknown>) => writeRecord({
      file: join(
        github,
        'o/shop/241.json',
      ),
      content: JSON.stringify({
        state: 'open',
        checks: '1 passed, 0 failed, 1 total',
        ...changed,
      }),
    })
    const linked = async () => (await linksOf({
      titan,
      key: 'preview',
    }))[0]

    const readAgain = async ({ title }: { title: string }) => {
      await titan.owner({
        args: [
          'task',
          'refresh-links',
          'preview',
        ],
      })
      await until({
        what: `Othrys to read "${title}"`,
        check: async () => (await linked())?.title === title,
      })
    }

    const wakes = () => worker.received.filter(text => text.includes(`1 new review comment on ${url}`)).length
    publish({ title: 'Opened' })
    await titan.owner({
      args: [
        'link',
        'preview',
        '--url',
        url,
      ],
    })
    await until({
      what: 'the first read of the pull request',
      check: async () => (await linked())?.comments === 0,
    })

    publish({
      title: 'Preview built',
      robotComments: 1,
    })
    await readAgain({ title: 'Preview built' })
    expect((await linked())?.comments).toBe(0)

    publish({
      title: 'A person wrote',
      robotComments: 1,
      comments: 1,
    })
    await readAgain({ title: 'A person wrote' })
    await until({
      what: 'the person\'s comment to reach the worker',
      check: () => wakes() === 1,
    })

    publish({
      title: 'A robot reviewed',
      robotComments: 2,
      comments: 1,
      reviews: [
        {
          user: 'review-robot',
          state: 'COMMENTED',
          at: '2026-01-05T10:00:00Z',
        },
      ],
    })
    await readAgain({ title: 'A robot reviewed' })
    await until({
      what: 'the robot\'s review to reach the worker',
      check: () => wakes() === 2,
    })
    expect(worker.received.some(text => text.includes('2 new review comments'))).toBe(false)
  },
)

test(
  'following a pull request asks GitHub only for what changed and still sees each change',
  async () => {
    const titan = await othrys.titan()
    const reviews = '/pulls/231/reviews'
    const pullRequest = {
      state: 'open',
      title: 'Fix the cart',
      checks: '1 passed, 0 failed, 1 total',
      conflicts: true,
      comments: 2,
      reviews: [
        {
          user: 'ana',
          state: 'CHANGES_REQUESTED',
          at: '2026-12-01T10:00:00Z',
        },
      ],
    }
    const { file } = await linkedPullRequest({
      titan,
      number: 231,
      pullRequest,
    })
    const read = async () => (await linksOf({
      titan,
      key: 'cart',
    }))[0]
    const requested = async () => (await read())?.changesRequested
    const refresh = () => titan.owner({
      args: [
        'task',
        'refresh-links',
        'cart',
      ],
    })
    await until({
      what: 'the first review to be read',
      check: async () => (await requested())?.includes('ana'),
    })
    await refresh()
    await until({
      what: 'the reviews to be read again',
      check: () => restCalls({ path: reviews }).length > 1,
    })
    expect(restCalls({ path: reviews })[0]).toBe(200)
    expect(new Set(restCalls({ path: reviews }).slice(1))).toEqual(new Set([304]))
    expect(await read()).toMatchObject({
      state: 'open',
      title: 'Fix the cart',
      checks: '1 passed, 0 failed, 1 total',
      conflicts: true,
      comments: 3,
      changesRequested: ['ana'],
    })
    const calls = readFileSync(
      join(
        github,
        'calls.jsonl',
      ),
      'utf8',
    ).split('\n')
      .filter(line => line.includes('"number=231"') || line.includes('/pulls/231'))
    expect(calls.filter(line => !line.includes('statusCheckRollup') && !line.includes(reviews))).toEqual([])

    writeRecord({
      file,
      content: JSON.stringify({
        ...pullRequest,
        reviews: [
          ...pullRequest.reviews,
          {
            user: 'ana',
            state: 'APPROVED',
            at: '2026-12-01T11:00:00Z',
          },
        ],
      }),
    })
    await refresh()
    await until({
      what: 'the approval to clear the requested changes',
      check: async () => (await requested())?.length === 0,
    })
    expect(restCalls({ path: reviews }).at(-1)).toBe(200)
  },
)

test.each([
  {
    name: 'the hourly limit is used up',
    refusal: {
      status: 403,
      headers: {
        'X-Ratelimit-Remaining': '0',
        'X-Ratelimit-Reset': '1798021800',
      },
      message: 'API rate limit exceeded for user ID 1. If you reach out to GitHub Support for help, please include the request ID.',
    },
    answersAt: '10:30 UTC',
    after: '2026-12-23T10:30:01Z',
  },
  {
    name: 'the hourly limit has no reset time',
    refusal: {
      status: 403,
      headers: { 'X-Ratelimit-Remaining': '0' },
      message: 'Access denied.',
    },
    answersAt: '10:01 UTC',
    after: '2026-12-23T10:01:01Z',
  },
  {
    name: 'GitHub names a wait',
    refusal: {
      status: 429,
      headers: { 'Retry-After': '630' },
      message: 'Too many requests.',
    },
    answersAt: '10:11 UTC',
    after: '2026-12-23T10:10:31Z',
  },
  {
    name: 'GitHub reports its secondary limit without a time',
    refusal: {
      status: 403,
      headers: {},
      message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
    },
    answersAt: '10:01 UTC',
    after: '2026-12-23T10:01:01Z',
  },
])(
  'a merge stops when $name while its branch rules are read, says when GitHub answers again and then goes through',
  async ({
    refusal,
    answersAt,
    after,
  }) => {
    const clock = useFakeClock({
      now: '2026-12-23T10:00:00Z',
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const { merge } = await linkedPullRequest({
      titan,
      number: 232,
      pullRequest: {
        state: 'open',
        checks: '1 passed, 0 failed, 1 total',
      },
    })
    const refusalFile = join(
      github,
      'refusal.json',
    )
    writeRecord({
      file: refusalFile,
      content: JSON.stringify({
        ...refusal,
        path: '/rules/branches/',
      }),
    })

    const refused = await titan.ownerRefused({ args: merge })
    expect(refused.code).toBe('UNAVAILABLE')
    expect(refused.error).toContain(answersAt)
    expect(merges({ number: 232 })).toBe(0)

    const rules = restCalls({ path: '/rules/branches/' })
    expect(rules).toEqual([refusal.status])
    const again = await titan.ownerRefused({ args: merge })
    expect(again.error).toContain(answersAt)
    expect(restCalls({ path: '/rules/branches/' })).toEqual(rules)
    expect(merges({ number: 232 })).toBe(0)

    rmSync(refusalFile)
    clock.set({ at: after })
    expect((await titan.owner({ args: merge })).merge).toBe('merged')
  },
)

const LOST_MERGE_AT = '2026-12-24T10:00:00Z'
const REQUEST_OVER = '10:01:00'
const REQUEST_OVER_AT = `2026-12-24T${REQUEST_OVER}Z`
const openPullRequest = {
  state: 'open',
  checks: '1 passed, 0 failed, 1 total',
}

test(
  'one merge call marks a draft ready and waits for its running check',
  async () => {
    const titan = await othrys.titan()
    const head = 'd'.repeat(40)
    const check = {
      name: 'Tests',
      head_sha: head,
      app: { id: 42 },
      status: 'in_progress',
      conclusion: null,
    }
    const {
      file,
      merge,
    } = await linkedPullRequest({
      titan,
      number: 241,
      pullRequest: {
        ...openPullRequest,
        head,
        draft: true,
        timingChecks: [check],
      },
    })
    const saved = () => JSON.parse(readFileSync(
      file,
      'utf8',
    ))
    const merging = titan.owner({ args: merge })
    await until({
      what: 'the draft to be ready while its check runs',
      check: () => !saved().draft,
    })
    expect(merges({ number: 241 })).toBe(0)
    writeRecord({
      file,
      content: JSON.stringify({
        ...saved(),
        timingChecks: [
          {
            ...check,
            status: 'completed',
            conclusion: 'success',
          },
        ],
      }),
    })
    expect((await merging).merge).toBe('merged')
    expect(merges({ number: 241 })).toBe(1)
  },
)

test(
  'a merge into another branch than the default one needs that branch named',
  async () => {
    const titan = await othrys.titan()
    const { merge } = await linkedPullRequest({
      titan,
      number: 242,
      pullRequest: {
        ...openPullRequest,
        base: 'feature/first',
      },
    })
    const refused = await titan.ownerRefused({ args: merge })
    expect(refused.error).toContain('goes into feature/first, not main')
    expect(merges({ number: 242 })).toBe(0)
    expect((await titan.owner({
      args: [
        ...merge,
        '--into',
        'feature/first',
      ],
    })).merge).toBe('merged')
    expect(merges({ number: 242 })).toBe(1)
  },
)

test(
  'a merge GitHub refuses over its limit goes through as soon as GitHub answers again',
  async () => {
    const clock = useFakeClock({
      now: LOST_MERGE_AT,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const { merge } = await linkedPullRequest({
      titan,
      number: 239,
      pullRequest: openPullRequest,
    })
    const refusalFile = join(
      github,
      'refusal.json',
    )
    writeRecord({
      file: refusalFile,
      content: JSON.stringify({
        status: 403,
        headers: { 'Retry-After': '20' },
        message: 'You have exceeded a secondary rate limit.',
        path: '/pulls/239/merge',
      }),
    })

    const refused = await titan.ownerRefused({ args: merge })
    expect(refused.code).toBe('MERGE_FAILED')
    expect(refused.error).toContain('GitHub rejected the merge')
    expect(merges({ number: 239 })).toBe(0)

    rmSync(refusalFile)
    clock.set({ at: '2026-12-24T10:00:21Z' })
    expect((await titan.owner({ args: merge })).merge).toBe('merged')
    expect(merges({ number: 239 })).toBe(1)
  },
)

test.each([
  {
    name: 'a 502',
    lostAnswer: { error: 'error: HTTP 502: Bad Gateway' },
  },
  {
    name: 'a 429',
    lostAnswer: { error: 'error: HTTP 429: Too Many Requests' },
  },
  {
    name: 'nothing before the call is stopped',
    lostAnswer: {},
  },
])(
  'a merge GitHub answers with $name is submitted again by the next merge, but not while the first may still run',
  async ({ lostAnswer }) => {
    const clock = useFakeClock({
      now: LOST_MERGE_AT,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const {
      file,
      merge,
    } = await linkedPullRequest({
      titan,
      number: 233,
      pullRequest: {
        ...openPullRequest,
        lostAnswer,
      },
    })
    const lost = await titan.ownerRefused({ args: merge })
    expect(lost.code).toBe('MERGE_FAILED')
    expect(lost.error).toContain(REQUEST_OVER)
    expect(merges({ number: 233 })).toBe(1)

    writeRecord({
      file,
      content: JSON.stringify(openPullRequest),
    })
    const early = await titan.owner({ args: merge })
    expect(early.merge).toBe('unknown')
    expect(early.detail).toContain(REQUEST_OVER)
    expect(merges({ number: 233 })).toBe(1)

    clock.set({ at: REQUEST_OVER_AT })
    writeRecord({
      file,
      content: JSON.stringify({
        ...openPullRequest,
        queueError: 'error: HTTP 502: Bad Gateway',
      }),
    })
    expect((await titan.owner({ args: merge })).merge).toBe('unknown')
    expect(merges({ number: 233 })).toBe(1)

    writeRecord({
      file,
      content: JSON.stringify(openPullRequest),
    })
    expect((await titan.owner({ args: merge })).merge).toBe('merged')
    expect(merges({ number: 233 })).toBe(2)
  },
)

test(
  'a merge that went through although its answer was lost is confirmed and not submitted again',
  async () => {
    const clock = useFakeClock({
      now: LOST_MERGE_AT,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const { merge } = await linkedPullRequest({
      titan,
      number: 234,
      pullRequest: {
        ...openPullRequest,
        lostAnswer: {
          error: 'error: HTTP 502: Bad Gateway',
          merged: true,
        },
      },
    })

    expect((await titan.ownerRefused({ args: merge })).code).toBe('MERGE_FAILED')
    clock.set({ at: REQUEST_OVER_AT })
    expect((await titan.owner({ args: merge })).merge).toBe('merged')
    expect(merges({ number: 234 })).toBe(1)
  },
)

test(
  'a merge cut by a server restart is submitted again once its request is over',
  async () => {
    const clock = useFakeClock({
      now: LOST_MERGE_AT,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const {
      file,
      merge,
    } = await linkedPullRequest({
      titan,
      number: 235,
      pullRequest: {
        ...openPullRequest,
        lostAnswer: {
          error: 'error: HTTP 502: Bad Gateway',
          held: true,
        },
      },
    })
    const gate = join(
      github,
      'merge-gate.json',
    )
    const cut = titan.ownerRefused({ args: merge })
    await until({
      what: 'GitHub to hold the merge request',
      check: () => existsSync(`${gate}.ready`),
    })
    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        rmSync(gate)
        await cut
      },
    })
    writeRecord({
      file,
      content: JSON.stringify(openPullRequest),
    })

    expect((await titan.owner({ args: merge })).merge).toBe('unknown')
    expect(merges({ number: 235 })).toBe(1)
    clock.set({ at: REQUEST_OVER_AT })
    expect((await titan.owner({ args: merge })).merge).toBe('merged')
    expect(merges({ number: 235 })).toBe(2)
  },
)

test(
  'starting a task keeps task branches from tracking the default branch',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
    })
    const staleTaskBranch = 'othrys/older-task-1'
    const featureBranch = 'fix/unrelated'

    for (const branch of [
      staleTaskBranch,
      featureBranch,
    ]) {
      git({
        cwd: project,
        args: [
          'branch',
          '--track',
          branch,
          'origin/main',
        ],
      })
    }

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Check task branch',
        '--key',
        'branch-check',
        '--project',
        'shop',
        '--ask',
        'Work',
      ],
    })
    const started = await titan.owner({
      args: [
        'task',
        'start',
        'branch-check',
      ],
    })
    const cwd = started.agent.folder as string
    const branch = git({
      cwd,
      args: [
        'symbolic-ref',
        '--quiet',
        '--short',
        'HEAD',
      ],
    })

    expect(branch).not.toBe('main')
    const upstreamOf = ({
      directory = project,
      branch,
    }: {
      directory?: string
      branch: string
    }) => git({
      cwd: directory,
      args: [
        'for-each-ref',
        '--format=%(upstream)',
        `refs/heads/${branch}`,
      ],
    })
    expect(upstreamOf({
      directory: cwd,
      branch,
    })).toBe('')
    expect(upstreamOf({ branch: staleTaskBranch })).toBe('')
    expect(upstreamOf({ branch: featureBranch })).toBe('refs/remotes/origin/main')
  },
)

test(
  'task starts fetch the requested base and refuse missing or invalid bases',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
    })

    for (const args of [
      [
        'checkout',
        '-q',
        '-b',
        'release/1',
      ],
      [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Release work',
      ],
      [
        'push',
        '-q',
        'origin',
        'release/1',
      ],
      [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Unpushed release work',
      ],
      [
        'checkout',
        '-q',
        'main',
      ],
    ]) {
      git({
        cwd: project,
        args,
      })
    }

    git({
      cwd: project,
      args: [
        'update-ref',
        'refs/remotes/origin/release/1',
        'refs/heads/main',
      ],
    })

    const create = async ({
      key,
      base,
    }: {
      key: string
      base: string
    }) => await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        `Patch ${key}`,
        '--key',
        key,
        '--project',
        'shop',
        '--base',
        base,
        '--ask',
        'Work',
      ],
    })
    await create({
      key: 'release-patch',
      base: 'release/1',
    })
    const started = await titan.owner({
      args: [
        'task',
        'start',
        'release-patch',
      ],
    })
    const cwd = started.agent.folder as string
    expect(git({
      cwd,
      args: [
        'log',
        '-1',
        '--format=%s',
      ],
    })).toBe('Release work')
    const state = loadTitan({ titanId: titan.id }).state
    expect(state.cards[state.keys['release-patch']]?.copy?.base).toBe('release/1')
    expect((await titan.agent({
      cwd,
      received: true,
    })).received[0]).toContain('open a pull request against `release/1` as a draft')

    const release = git({
      cwd: project,
      args: [
        'rev-parse',
        'refs/remotes/origin/release/1',
      ],
    })
    git({
      cwd: project,
      args: [
        'update-ref',
        'refs/remotes/origin/release/missing',
        release,
      ],
    })

    await create({
      key: 'missing-base',
      base: 'release/missing',
    })
    expect(await titan.ownerRefused({
      args: [
        'task',
        'start',
        'missing-base',
      ],
    })).toMatchObject({
      code: 'COPY_FAILED',
      error: expect.stringContaining('origin has no branch release/missing'),
    })

    await create({
      key: 'invalid-base',
      base: 'release/1~1',
    })
    expect(await titan.ownerRefused({
      args: [
        'task',
        'start',
        'invalid-base',
      ],
    })).toMatchObject({ code: 'COPY_FAILED' })
  },
)

test(
  'a branch task lands by fast-forwarding its base in the project checkout, for the owner or Titan but never a worker, refuses a dirty checkout or a diverged branch, and its copy then counts as landed',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })

    const work = async ({ key }: { key: string }) => {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Land ${key}`,
          '--key',
          key,
          '--project',
          'shop',
          '--ask',
          'Work',
        ],
      })
      const cwd = (await titan.owner({
        args: [
          'task',
          'start',
          key,
        ],
      })).agent.folder as string
      const file = `${key}.txt`
      writeFileSync(
        join(
          cwd,
          file,
        ),
        `${key} work\n`,
      )
      git({
        cwd,
        args: [
          'add',
          file,
        ],
      })
      git({
        cwd,
        args: [
          'commit',
          '-q',
          '-m',
          `${key} work`,
        ],
      })

      return {
        cwd,
        head: git({
          cwd,
          args: [
            'rev-parse',
            'HEAD',
          ],
        }),
      }
    }

    const main = () => git({
      cwd: project,
      args: [
        'rev-parse',
        'main',
      ],
    })
    const first = await work({ key: 'first' })
    const second = await work({ key: 'second' })
    const start = main()
    const session = await titan.chat({ text: 'Land the branches when they are ready.' })
    await until({
      what: 'Titan\'s first turn to finish',
      check: () => session.answered === 1,
    })

    expect(await titan.as({ session: await titan.agent({ cwd: first.cwd }) }).refused({
      args: [
        'task',
        'merge',
        'first',
      ],
    })).toMatchObject({ code: 'FORBIDDEN' })
    git({
      cwd: project,
      args: [
        'switch',
        '--detach',
      ],
    })
    expect(await titan.ownerRefused({
      args: [
        'task',
        'merge',
        'first',
      ],
    })).toMatchObject({
      code: 'CONFLICT',
      error: expect.stringContaining('checked out on main'),
    })
    git({
      cwd: project,
      args: [
        'switch',
        'main',
      ],
    })
    git({
      cwd: project,
      args: [
        'config',
        'status.showUntrackedFiles',
        'no',
      ],
    })
    writeFileSync(
      join(
        project,
        'scratch.txt',
      ),
      'not committed\n',
    )
    expect(await titan.ownerRefused({
      args: [
        'task',
        'merge',
        'first',
      ],
    })).toMatchObject({ error: expect.stringContaining('uncommitted changes') })
    rmSync(join(
      project,
      'scratch.txt',
    ))
    expect(main()).toBe(start)

    expect(await titan.ownerRefused({
      args: [
        'task',
        'merge',
        'first',
        '--if-revision',
        '0',
      ],
    })).toMatchObject({
      code: 'CONFLICT',
      error: expect.stringContaining('expected 0'),
    })
    expect(main()).toBe(start)

    git({
      cwd: project,
      args: [
        'config',
        'core.excludesFile',
        join(
          project,
          '.git',
          'landing-excludes',
        ),
      ],
    })
    writeFileSync(
      join(
        project,
        '.git',
        'landing-excludes',
      ),
      'first.txt\n',
    )
    const ignored = join(
      project,
      'first.txt',
    )
    writeFileSync(
      ignored,
      'local work\n',
    )
    expect(await titan.ownerRefused({
      args: [
        'task',
        'merge',
        'first',
      ],
    })).toMatchObject({ code: 'MERGE_FAILED' })
    expect(main()).toBe(start)
    rmSync(ignored)

    git({
      cwd: project,
      args: [
        'config',
        'branch.main.mergeOptions',
        '--squash',
      ],
    })
    const landFirst = () => titan.owner({
      args: [
        'task',
        'merge',
        'first',
        '--actor',
        'titan',
        '--event-id',
        'land-first',
      ],
    })
    const receipts = await Promise.all([
      landFirst(),
      landFirst(),
    ])

    for (const receipt of receipts) {
      expect(receipt).toMatchObject({
        merge: 'merged',
        into: 'main',
        before: start,
        commit: first.head,
      })
    }

    expect(receipts.filter(receipt => receipt.duplicate)).toHaveLength(1)
    expect(main()).toBe(first.head)
    expect(await titan.owner({
      args: [
        'task',
        'merge',
        'first',
        '--event-id',
        'land-first',
        '--if-revision',
        '0',
      ],
    })).toMatchObject({
      duplicate: expect.any(String),
      before: start,
      commit: first.head,
    })
    expect((await titan.owner({
      args: [
        'task',
        'copy',
        'first',
      ],
    })).check).toMatchObject({ landed: true })

    expect(await titan.ownerRefused({
      args: [
        'task',
        'merge',
        'second',
      ],
    })).toMatchObject({ error: expect.stringContaining('has diverged from main') })
    expect(main()).toBe(first.head)
    git({
      cwd: second.cwd,
      args: [
        'rebase',
        '-q',
        'main',
      ],
    })
    const rebased = git({
      cwd: second.cwd,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    expect(await titan.owner({
      args: [
        'task',
        'merge',
        'second',
      ],
    })).toMatchObject({ commit: rebased })
    expect(main()).toBe(rebased)
    await until({
      what: 'Titan to be woken for the owner\'s landing',
      check: () => session.received.some(text => text.includes(`landed on main at ${rebased.slice(
        0,
        12,
      )}`)),
    })
    expect(session.received.some(text => text.includes(`landed on main at ${first.head.slice(
      0,
      12,
    )}`))).toBe(false)
  },
)

test(
  'only the owner discards a kept copy, and Othrys first saves its commits and uncommitted changes under refs/othrys/discarded/<task>',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Abandoned idea',
        '--key',
        'abandoned',
        '--project',
        'shop',
        '--ask',
        'Work',
      ],
    })
    const cwd = (await titan.owner({
      args: [
        'task',
        'start',
        'abandoned',
      ],
    })).agent.folder as string
    git({
      cwd,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Committed idea',
      ],
    })
    const committed = git({
      cwd,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    writeFileSync(
      join(
        cwd,
        'README.md',
      ),
      'shop, staged\n',
    )
    git({
      cwd,
      args: [
        'add',
        '--',
        'README.md',
      ],
    })
    git({
      cwd,
      args: [
        'update-index',
        '--assume-unchanged',
        'README.md',
      ],
    })
    writeFileSync(
      join(
        cwd,
        'README.md',
      ),
      'shop, edited\n',
    )
    writeFileSync(
      join(
        cwd,
        'draft.txt',
      ),
      'unsaved draft\n',
    )
    const id = (await titan.task({ key: 'abandoned' })).id as string
    const discard = [
      'task',
      'copy',
      'abandoned',
      'remove',
      '--discard',
    ]

    expect(await titan.ownerRefused({
      args: [
        ...discard,
        '--actor',
        'titan',
      ],
    })).toMatchObject({ code: 'FORBIDDEN' })
    expect(await titan.as({ session: await titan.agent({ cwd }) }).refused({ args: discard })).toMatchObject({ code: 'FORBIDDEN' })
    expect(existsSync(join(
      cwd,
      'draft.txt',
    ))).toBe(true)

    git({
      cwd,
      args: [
        'update-index',
        '--skip-worktree',
        'README.md',
      ],
    })
    expect(await titan.ownerRefused({ args: discard })).toMatchObject({
      code: 'COPY_FAILED',
      error: expect.stringContaining('skip-worktree'),
    })
    expect(existsSync(cwd)).toBe(true)
    git({
      cwd,
      args: [
        'update-index',
        '--no-skip-worktree',
        'README.md',
      ],
    })

    git({
      cwd,
      args: [
        'update-index',
        '--add',
        '--cacheinfo',
        `160000,${committed},nested`,
      ],
    })
    expect(await titan.ownerRefused({ args: discard })).toMatchObject({
      code: 'COPY_FAILED',
      error: expect.stringContaining('nested repository'),
    })
    expect(existsSync(cwd)).toBe(true)
    git({
      cwd,
      args: [
        'update-index',
        '--force-remove',
        'nested',
      ],
    })

    const firstRef = `refs/othrys/discarded/${id}`
    git({
      cwd: project,
      args: [
        'update-ref',
        firstRef,
        committed,
      ],
    })
    const discarded = await titan.owner({ args: discard })
    const saved = `${firstRef}-2`
    expect(discarded.copy).toMatchObject({
      state: 'removed',
      reason: expect.stringContaining(saved),
    })
    expect(existsSync(cwd)).toBe(false)
    expect(git({
      cwd: project,
      args: [
        'rev-parse',
        firstRef,
      ],
    })).toBe(committed)
    expect(git({
      cwd: project,
      args: [
        'rev-parse',
        `${saved}~2`,
      ],
    })).toBe(committed)
    expect(git({
      cwd: project,
      args: [
        'show',
        `${saved}^:README.md`,
      ],
    })).toBe('shop, staged')
    expect(git({
      cwd: project,
      args: [
        'show',
        `${saved}:draft.txt`,
      ],
    })).toBe('unsaved draft')
    expect(git({
      cwd: project,
      args: [
        'show',
        `${saved}:README.md`,
      ],
    })).toBe('shop, edited')
  },
)

test(
  'attaching a repository to another Titan succeeds with its existing owner visible and keeps existing work',
  async () => {
    const owner = await othrys.titan()
    const other = await othrys.titan()
    const path = owner.folder({ name: 'owned-project' })
    await owner.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    const task = await owner.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Keep this work',
        '--project',
        path,
      ],
    })
    const attached = await other.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    const expectedOwner = expect.objectContaining({ reason: expect.stringContaining(owner.id) })
    expect(attached.notices).toEqual(expect.arrayContaining([expectedOwner]))
    expect((await owner.task({ key: task.card.id })).title).toBe('Keep this work')
    expect((await other.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path,
        state: 'attached',
      }),
    ]))
  },
)

test(
  'a keeper choice moves open work atomically, reports its defaults and preserves dependencies within the moved group',
  async () => {
    const owner = await othrys.titan()
    const path = owner.folder({ name: 'legacy-shared' })
    await owner.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    const legacy = await legacyDuplicate({
      othrys,
      id: 'legacy-project-owner',
      projects: [{ path }],
    })
    const task = await legacy.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Legacy work',
        '--project',
        path,
      ],
    })
    expect((await legacy.task({ key: task.card.id })).project).toBe('legacy-shared')
    await legacy.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    const setupRun = await operation({
      env: process.env,
      args: [
        'setup',
        'check',
        '--titan',
        legacy.id,
      ],
    })
    expect(setupRun.status).toBe(1)
    const setup = parsed(setupRun)
    expect(setup.missing).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: `project-owner:${path}`,
        missing: expect.stringContaining(owner.id),
        by: 'owner',
      }),
    ]))
    expect(setup.missing.find((item: { name: string }) => item.name === `project-owner:${path}`).missing).toContain(legacy.id)
    expect((await owner.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path,
        state: 'attached',
      }),
    ]))
    const dependent = await legacy.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Dependent work',
        '--project',
        path,
      ],
    })
    const free = await legacy.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Independent work',
        '--project',
        path,
      ],
    })
    await legacy.owner({
      args: [
        'task',
        'depend',
        dependent.card.id,
        '--on',
        task.card.id,
      ],
    })
    expect((await legacy.task({ key: free.card.id })).title).toBe('Independent work')
    expect((await legacy.task({ key: task.card.id })).title).toBe('Legacy work')
    expect((await legacy.task({ key: dependent.card.id })).title).toBe('Dependent work')
    expect((await owner.ownerRefused({
      args: [
        'task',
        'show',
        free.card.id,
      ],
    })).code).toBe('NOT_FOUND')
    const extra = legacy.folder({ name: 'legacy-extra' })
    await legacy.owner({
      args: [
        'project',
        'add',
        extra,
      ],
    })
    expect((await owner.ownerRefused({
      args: [
        'project',
        'keep',
        path,
        '--if-revision',
        '0',
      ],
    })).code).toBe('REVISION_CONFLICT')
    const kept = await owner.owner({
      args: [
        'project',
        'keep',
        path,
        '--if-revision',
        String((await owner.owner({
          args: [
            'project',
            'list',
          ],
        })).revision),
      ],
    })
    expect(kept.moved).toEqual(expect.arrayContaining([
      task.card.id,
      dependent.card.id,
      free.card.id,
    ]))
    expect((await owner.task({ key: task.card.id })).title).toBe('Legacy work')
    expect((await owner.task({ key: dependent.card.id })).title).toBe('Dependent work')
    const prerequisites = (await owner.task({ key: dependent.card.id })).prerequisites
    expect(prerequisites).toContainEqual(expect.objectContaining({ id: task.card.id }))
    expect(kept.notices).toBeDefined()
    expect((await owner.task({ key: free.card.id })).title).toBe('Independent work')
    expect(readEvents({
      titanId: owner.id,
      cardId: task.card.id,
      types: ['task.moved-in'],
    }))
      .toContainEqual(expect.objectContaining({
        data: expect.objectContaining({ from: legacy.id }),
      }))
    expect((await legacy.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toEqual([
      expect.objectContaining({
        path: extra,
        state: 'attached',
      }),
    ])
    expect((await owner.owner({
      args: [
        'project',
        'keep',
        path,
      ],
    })).moved).toEqual([])
    const departure = readEvents({
      titanId: legacy.id,
      cardId: task.card.id,
    })
    expect(departure.filter(event => event.type === 'task.moved-out')).toHaveLength(1)
    expect(readEvents({
      titanId: owner.id,
      cardId: task.card.id,
    }))
      .toContainEqual(expect.objectContaining({ type: 'task.created' }))
    const changed = await owner.owner({
      args: [
        'task',
        'rename',
        task.card.id,
        '--title',
        'Work after the move',
      ],
    })
    await othrys.restart()
    expect((await owner.task({ key: task.card.id })).title).toBe('Work after the move')
    const sourceHistory = readEvents({
      titanId: legacy.id,
      cardId: task.card.id,
    })
    expect(sourceHistory.map(event => event.id)).toEqual(departure.map(event => event.id))
    expect(sourceHistory).not.toContainEqual(expect.objectContaining({ id: changed.event.id }))
    expect(readEvents({
      titanId: owner.id,
      cardId: task.card.id,
    }))
      .toContainEqual(expect.objectContaining({ id: changed.event.id }))
  },
)

test(
  'parent-folder attachment preserves rules, guards one revision and retries once',
  async () => {
    const titan = await othrys.titan()
    const parent = titan.folder({ name: 'repositories' })
    const first = join(
      parent,
      'atlas',
    )
    const second = join(
      parent,
      'boreal',
    )
    mkdirSync(
      join(
        first,
        '.git',
      ),
      { recursive: true },
    )
    mkdirSync(
      join(
        second,
        '.git',
      ),
      { recursive: true },
    )
    const args = [
      'project',
      'add',
      parent,
      '--landing',
      'branch',
      '--merge',
      'titan',
      '--if-revision',
      String((await titan.owner({
        args: [
          'project',
          'list',
        ],
      })).revision),
      '--event-id',
      'constructor',
    ]
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { chatCollapsed: true } }),
        '--event-id',
        'constructor:0',
      ],
    })
    await titan.owner({ args })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toEqual([
      expect.objectContaining({
        path: first,
        landing: 'branch',
        merge: 'titan',
      }),
      expect.objectContaining({
        path: second,
        landing: 'branch',
        merge: 'titan',
      }),
    ])
    const noOpArgs = [
      ...args.slice(
        0,
        -4,
      ),
      '--if-revision',
      String((await titan.owner({
        args: [
          'project',
          'list',
        ],
      })).revision),
      '--event-id',
      '__proto__',
    ]
    await titan.owner({ args: noOpArgs })
    await othrys.restart()
    const third = join(
      parent,
      'cedar',
    )
    mkdirSync(
      join(
        third,
        '.git',
      ),
      { recursive: true },
    )
    await titan.owner({ args: noOpArgs })
    await titan.owner({ args })
    expect((await titan.owner({
      args: [
        'project',
        'list',
      ],
    })).projects).toHaveLength(2)
    expect((await titan.ownerRefused({
      args: [
        'project',
        'add',
        parent,
        '--if-revision',
        '0',
      ],
    })).code).toBe('REVISION_CONFLICT')
  },
)

test(
  'a new task asks its remote for the base, the default branch and the taken names at the same time',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const asked = mkdtempSync(join(
      process.env.TMPDIR!,
      'asked-together-',
    ))
    const realGit = execFileSync(
      'sh',
      [
        '-c',
        'command -v git',
      ],
      { encoding: 'utf8' },
    ).trim()
    writeFileSync(
      join(
        asked,
        'git',
      ),
      `#!/bin/sh
case "$3 $4" in
  'fetch --quiet') question=fetch ;;
  'ls-remote --symref') question=default ;;
  'ls-remote --heads') question=names ;;
  *) exec ${realGit} "$@" ;;
esac
touch ${asked}/$question
tries=0
until [ -e ${asked}/fetch ] && [ -e ${asked}/default ] && [ -e ${asked}/names ]; do
  tries=$((tries + 1))
  [ $tries -lt 100 ] || { echo "$question was asked alone" >&2; exit 1; }
  sleep 0.05
done
exec ${realGit} "$@"
`,
      { mode: 0o755 },
    )
    const path = process.env.PATH
    process.env.PATH = `${asked}:${path}`
    onTestFinished(() => {
      process.env.PATH = path
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Ask together',
        '--key',
        'ask-together',
        '--project',
        'shop',
      ],
    })
    expect((await titan.task({ key: 'ask-together' })).copy).toContain('(active)')
  },
)

test(
  'a new task gets no copy when its remote does not say which names are taken',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
      name: 'silent-remote',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Ask in vain',
        '--key',
        'ask-in-vain',
        '--project',
        'silent-remote',
      ],
    })
    const folder = mkdtempSync(join(
      process.env.TMPDIR!,
      'silent-remote-',
    ))
    const path = process.env.PATH
    const realGit = execFileSync(
      'sh',
      [
        '-c',
        'command -v git',
      ],
      { encoding: 'utf8' },
    ).trim()
    writeFileSync(
      join(
        folder,
        'git',
      ),
      `#!/bin/sh
[ "$3 $4" != 'ls-remote --heads' ] || { echo 'the remote hung up' >&2; exit 1; }
exec ${realGit} "$@"
`,
      { mode: 0o755 },
    )
    process.env.PATH = `${folder}:${path}`
    onTestFinished(() => {
      process.env.PATH = path
    })
    const refused = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'ask-in-vain',
        '--level',
        'medium',
      ],
    })
    expect(refused.error).toContain('the remote hung up')
    expect((await titan.task({ key: 'ask-in-vain' })).copy).toBeUndefined()
  },
)

test(
  'readable branch names strip accents and punctuation, shorten at words, and avoid local and remote collisions',
  async () => {
    const titleTitan = await othrys.titan()
    const titleProject = await createProject({
      titan: titleTitan,
      landing: 'branch',
    })
    await titleTitan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Poséidon!',
      ],
    })

    const start = async ({
      title,
      key,
    }: {
      title: string
      key: string
    }) => {
      await titleTitan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          title,
          '--key',
          key,
          '--project',
          'shop',
        ],
      })
      const started = await titleTitan.owner({
        args: [
          'task',
          'start',
          key,
        ],
      })

      const { id } = await titleTitan.task({ key })

      if (typeof id !== 'string') {
        throw new Error('Expected the created task ID')
      }

      return {
        id,
        branch: git({
          cwd: started.agent.folder,
          args: [
            'branch',
            '--show-current',
          ],
        }),
      }
    }

    expect((await start({
      title: 'Clientes atendídos / ven\u1ab0das: chart!',
      key: 'accents',
    })).branch).toBe('poseidon/clientes-atendidos-vendas-chart')
    expect((await start({
      title: 'The chart of the vendas and clientes atendidos across projects',
      key: 'filler',
    })).branch).toBe('poseidon/chart-vendas-clientes-atendidos-across')
    const punctuation = await start({
      title: '!!!',
      key: 'punctuation',
    })
    expect(punctuation.branch).toBe(`poseidon/${punctuation.id.replace(
      /^task-/,
      '',
    ).slice(
      0,
      8,
    )}`)
    git({
      cwd: titleProject,
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'Local project commit',
      ],
    })
    git({
      cwd: titleProject,
      args: [
        'branch',
        'origin/main',
      ],
    })
    git({
      cwd: titleProject,
      args: [
        'branch',
        'Poseidon/Chart',
      ],
    })
    git({
      cwd: titleProject,
      args: [
        'push',
        'origin',
        'HEAD:refs/heads/poseidon/chart-2',
      ],
    })
    expect((await start({
      title: 'Chart',
      key: 'head-chart',
    })).branch).toBe('poseidon/chart-3')
    expect(git({
      cwd: titleProject,
      args: [
        'log',
        '-1',
        '--format=%s',
        'refs/heads/poseidon/chart-3',
      ],
    })).toBe('init')
    await titleTitan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'HEAD',
      ],
    })
    expect((await start({
      title: 'Symref',
      key: 'symref',
    })).branch).toBe('head-2/symref')
  },
)

test(
  'a message to a saved idea without a project starts its worker in a scratch folder of its own',
  async () => {
    const titan = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'idea-chat',
        '--title',
        'Idea from chat',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'idea-chat',
        '--text',
        'Start on the idea',
        '--harness',
        'claude',
      ],
    })
    const folder = join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
      card.id,
      'scratch',
    )
    await until({
      what: 'the scratch folder of the idea',
      check: () => existsSync(folder),
    })
    const worker = await titan.agent({ cwd: realpathSync(folder) })
    await until({
      what: 'the idea worker to receive the first message',
      check: () => worker.received.some(text => text.includes('Start on the idea')),
    })
  },
)

test(
  'a projectless worker starts in scratch and gets directions to its project copy when a project is attached',
  async () => {
    const titan = await othrys.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Sketch an idea',
        '--key',
        'idea',
        '--brief',
        'Sketch the idea',
        '--harness',
        'claude',
      ],
    })
    expect(created.launch).toBe('started')
    const task = (await titan.task({ key: 'idea' })).id as string
    const scratch = realpathSync(join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
      task,
      'scratch',
    ))
    const worker = await titan.agent({ cwd: scratch })
    await until({
      what: 'the idea worker’s first turn',
      check: () => worker.answered === 1,
    })
    const sketch = join(
      scratch,
      'sketch.md',
    )
    writeFileSync(
      sketch,
      'first sketch\n',
    )

    const missing = titan.folder({ name: 'missing-project' })
    await titan.owner({
      args: [
        'project',
        'add',
        missing,
      ],
    })
    writeFileSync(
      join(
        missing,
        '.git',
      ),
      'invalid git metadata\n',
    )
    const unreadable = await titan.owner({
      args: [
        'task',
        'project',
        'idea',
        '--project',
        'missing-project',
      ],
    })
    expect(unreadable.worker).toContain('could not inspect the project repository')

    rmSync(
      missing,
      { recursive: true },
    )
    const unavailable = await titan.owner({
      args: [
        'task',
        'project',
        'idea',
        '--project',
        'missing-project',
      ],
    })
    expect(unavailable.worker).toContain('the project folder is unavailable')

    const notes = titan.folder({ name: 'idea-notes' })
    await titan.owner({
      args: [
        'project',
        'add',
        notes,
      ],
    })
    const plain = await titan.owner({
      args: [
        'task',
        'project',
        'idea',
        '--project',
        notes,
      ],
    })
    const destination = realpathSync(notes)
    expect(plain.worker).toBe(`asked to continue in ${destination}`)
    const saved = await titan.owner({
      args: [
        'task',
        'show',
        'idea',
        '--full',
      ],
    })
    expect(saved.task.folder).toBe(destination)
    await until({
      what: 'the worker to receive the plain project folder',
      check: () => worker.received.some(text => text.includes(`Continue the work in ${JSON.stringify(destination)}`)),
    })

    const project = await createProject({
      titan,
      landing: 'pr',
      name: 'later',
    })
    const attached = await titan.owner({
      args: [
        'task',
        'project',
        'idea',
        '--project',
        'later',
      ],
    })
    const { copy } = await titan.owner({
      args: [
        'task',
        'copy',
        'idea',
      ],
    })
    expect(copy).toMatchObject({
      project: realpathSync(project),
      state: 'active',
    })
    expect(copy.path).not.toBe(realpathSync(project))
    expect(attached.worker).toBe(`asked to continue in ${copy.path}`)
    const told = await until({
      what: 'the worker to be told where to continue',
      check: () => worker.received.find(text => text.includes(`Continue the work in ${JSON.stringify(copy.path)}`)),
    })
    expect(told).toContain(scratch)
    expect(readFileSync(
      sketch,
      'utf8',
    )).toBe('first sketch\n')

    const other = titan.folder({ name: 'other-project' })
    await titan.owner({
      args: [
        'project',
        'add',
        other,
      ],
    })
    const reassigned = await titan.owner({
      args: [
        'task',
        'project',
        'idea',
        '--project',
        other,
      ],
    })
    expect(reassigned.worker).toContain('the task still has a copy')
    expect(reassigned.worker).toContain(copy.path)
  },
)

test(
  'a plain folder outside git attaches as a project, and its task’s worker works in that folder with no copy',
  async () => {
    const titan = await othrys.titan()
    const notes = titan.folder({ name: 'notes' })
    writeFileSync(
      join(
        notes,
        'todo.md',
      ),
      'tidy up\n',
    )
    await titan.owner({
      args: [
        'project',
        'add',
        notes,
      ],
    })
    expect((await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Tidy the notes',
        '--key',
        'tidy',
        '--brief',
        'Tidy the notes',
        '--project',
        'notes',
        '--harness',
        'claude',
      ],
    })).launch).toBe('started')

    const worker = await titan.agent({ cwd: realpathSync(notes) })
    await until({
      what: 'the notes worker’s first turn',
      check: () => worker.answered === 1,
    })
    expect((await titan.owner({
      args: [
        'task',
        'copy',
        'tidy',
      ],
    })).copy).toBe('none: this task has no copy of its own')
  },
)

test(
  'a project reassigned by a checkout hook refuses the old copy and starts in the new project',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Iris',
      ],
    })
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    const other = await createProject({
      titan,
      landing: 'branch',
      name: 'other',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Reassign',
        '--key',
        'drift',
        '--project',
        'shop',
      ],
    })
    const hooks = join(
      project,
      'drift-hooks',
    )
    const orphanMarker = join(
      project,
      'unrecorded-folder',
    )
    mkdirSync(hooks)
    writeFileSync(
      join(
        hooks,
        'post-checkout',
      ),
      `#!${process.execPath}
const { execFileSync } = require('node:child_process')
require('node:fs').writeFileSync(${JSON.stringify(orphanMarker)}, process.cwd())
execFileSync(process.execPath, ${JSON.stringify([
  PAGE_COMMAND,
  titan.id,
  'task',
  'project',
  'drift',
  '--project',
  'other',
])})
`,
      { mode: 0o700 },
    )
    git({
      cwd: project,
      args: [
        'config',
        'core.hooksPath',
        hooks,
      ],
    })

    try {
      expect((await titan.ownerRefused({
        args: [
          'task',
          'start',
          'drift',
        ],
      })).code).toBe('CONFLICT')
      const moved = (await titan.owner({
        args: [
          'task',
          'show',
          'drift',
          '--full',
        ],
      })).task
      expect(moved.project).toBe(columnOf({ path: other }))
      expect(moved.copy).toBeUndefined()
      expect(moved.sessionIds ?? []).toEqual([])
    } finally {
      git({
        cwd: project,
        args: [
          'config',
          '--unset',
          'core.hooksPath',
        ],
      })
    }

    await titan.owner({
      args: [
        'task',
        'start',
        'drift',
      ],
    })
    expect((await titan.owner({
      args: [
        'task',
        'copy',
        'drift',
      ],
    })).copy.project).toBe(other)
    const orphan = readFileSync(
      orphanMarker,
      'utf8',
    )
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Reuse clean slot',
        '--key',
        'reuse',
        '--project',
        'shop',
      ],
    })
    const reused = await titan.owner({
      args: [
        'task',
        'start',
        'reuse',
      ],
    })
    expect(reused.agent.folder).toBe(orphan)
    expect(git({
      cwd: project,
      args: [
        'branch',
        '--list',
        'iris/reassign',
      ],
    })).toContain('iris/reassign')
  },
)

test(
  'Titans that share a project choose a keeper for it, and keeping it takes it off the others',
  async () => {
    const first = await othrys.titan()
    const second = await othrys.titan()
    const path = first.folder({ name: 'shared-between-titans' })
    const add = async ({ titan }: { titan: Titan }) => JSON.stringify((await titan.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })).notices ?? [])

    const keeperItem = async ({ titan }: { titan: Titan }) => {
      const { missing } = parsed(await operation({
        env: process.env,
        args: [
          'setup',
          'check',
          '--titan',
          titan.id,
        ],
      }))

      return missing.find((item: { name: string }) => item.name === `project-owner:${path}`)?.missing
    }

    await add({ titan: first })
    expect(await keeperItem({ titan: first })).toBeUndefined()

    const warning = await add({ titan: second })
    expect(warning).toContain(`is also attached to Titan ${first.id}`)
    expect(await keeperItem({ titan: first })).toBe(`repository ${path} is attached to Titans ${[
      first.id,
      second.id,
    ].sort().join(', ')}`)

    await first.owner({
      args: [
        'project',
        'keep',
        path,
      ],
    })
    expect(savedSettings().projects['shared-between-titans']!.titans).toEqual([first.id])
    expect(await keeperItem({ titan: first })).toBeUndefined()
  },
)

test(
  'helper-agent records do not block keeper selection or individual task moves',
  async () => {
    const keeper = await othrys.titan()
    const path = keeper.folder({ name: 'helpers-project' })
    await keeper.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    const source = await legacyDuplicate({
      othrys,
      id: 'helper-project-source',
      projects: [
        {
          path,
          landing: 'branch',
        },
      ],
    })
    const created = await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Finished work',
        '--project',
        path,
      ],
    })
    const parent = created.card.id
    await source.owner({
      args: [
        'push',
        '--key',
        'helper-record',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'general-purpose helper',
        parent,
        activity: 'finished',
        agent: {
          provider: 'claude',
          sessionId: 'helper-session',
          agentId: 'helper',
        },
        source: {
          adapter: 'hooks',
          objectId: 'helper-record',
        },
      }),
    })
    const workChild = await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Real subtask',
        '--project',
        path,
      ],
    })
    await source.owner({
      args: [
        'task',
        'parent',
        workChild.card.id,
        parent,
      ],
    })
    await source.owner({
      args: [
        'task',
        'depend',
        workChild.card.id,
        '--on',
        parent,
      ],
    })
    const moved = await source.owner({
      args: [
        'task',
        'move',
        parent,
        '--to-titan',
        keeper.id,
      ],
    })
    expect(moved.notices).toBeDefined()
    expect((await source.task({ key: workChild.card.id })).parent).toBe('none')
    expect((await source.task({ key: workChild.card.id })).prerequisites).toEqual([])
    expect((await source.task({ key: workChild.card.id })).notices).toBeDefined()
    await keeper.owner({
      args: [
        'project',
        'keep',
        path,
      ],
    })
    expect((await keeper.task({ key: parent })).title).toBe('Finished work')
    expect((await source.owner({
      args: [
        'task',
        'sessions',
      ],
    })).sessions).toContainEqual(expect.objectContaining({
      id: 'claude:helper-session/helper',
      task: 'none',
    }))
    expect((await keeper.ownerRefused({
      args: [
        'task',
        'show',
        'helper-record',
      ],
    })).code).toBe('NOT_FOUND')
    const target = await othrys.titan()
    await keeper.owner({
      args: [
        'project',
        'remove',
        path,
      ],
    })
    await target.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    await keeper.owner({
      args: [
        'push',
        '--key',
        'second-helper',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        title: 'Second helper',
        parent,
        activity: 'finished',
        agent: {
          provider: 'codex',
          sessionId: 'second-session',
          agentId: 'second',
        },
        source: {
          adapter: 'hooks',
          objectId: 'second-helper',
        },
      }),
    })
    const movedTask = (await keeper.owner({
      args: [
        'task',
        'show',
        parent,
        '--full',
      ],
    })).task
    const stream = join(
      movedTask.workerLogDir,
      'worker.log',
    )
    mkdirSync(
      join(
        stream,
        '..',
      ),
      { recursive: true },
    )
    appendFileSync(
      stream,
      'note: Immediately before the move\n',
    )
    await keeper.owner({
      args: [
        'task',
        'move',
        parent,
        '--to-titan',
        target.id,
      ],
    })
    expect((await target.task({ key: parent })).title).toBe('Finished work')
    expect((await target.owner({
      args: [
        'task',
        'show',
        parent,
        '--full',
      ],
    })).task.workerLog.latest.text).toBe('Immediately before the move')
    appendFileSync(
      stream,
      'note: Written to the same stream after the move\n',
    )
    await until({
      what: 'the moved worker stream to keep following',
      check: async () => (await target.owner({
        args: [
          'task',
          'show',
          parent,
          '--full',
        ],
      })).task.workerLog?.latest.text === 'Written to the same stream after the move',
    })

    expect((await keeper.owner({
      args: [
        'task',
        'sessions',
      ],
    })).sessions).toContainEqual(expect.objectContaining({
      id: 'codex:second-session/second',
      task: 'none',
    }))
    expect((await target.ownerRefused({
      args: [
        'task',
        'show',
        'second-helper',
      ],
    })).code).toBe('NOT_FOUND')
  },
)

test(
  'copy reuse skips an ordinary retained directory inside the source repository',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
      name: 'retained-directory',
    })
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Retained directory',
        '--project',
        project,
      ],
    })).card.id as string
    const first = (await titan.owner({
      args: [
        'task',
        'start',
        task,
      ],
    })).agent.folder as string
    await titan.owner({
      args: [
        'task',
        'copy',
        task,
        'remove',
        '--safe',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'detach',
        task,
      ],
    })
    const ordinary = join(
      project,
      'ignored-retained',
    )
    mkdirSync(ordinary)
    appendFileSync(
      join(
        project,
        '.git',
        'info',
        'exclude',
      ),
      '\nignored-retained/\n',
    )
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        const card = writer.state.cards[task]!
        writer.append({
          event: {
            ...base({
              state: writer.state,
              cardId: task,
              meta: {
                actor: 'fixture',
                at: new Date().toISOString(),
              },
            }),
            type: 'task.copy',
            data: {
              before: card.copy!,
              after: {
                ...card.copy!,
                path: ordinary,
              },
            },
          },
        })
      },
    })
    expect((await titan.owner({
      args: [
        'task',
        'start',
        task,
      ],
    })).agent.folder).toBe(first)
    expect(git({
      cwd: project,
      args: [
        'branch',
        '--show-current',
      ],
    })).toBe('main')
  },
)

test(
  'copy reuse protects a worker running in a released slot subdirectory',
  async () => {
    const source = await othrys.titan()
    const peer = await othrys.titan()
    const project = await createProject({
      titan: source,
      landing: 'branch',
      name: 'nested-worker',
    })
    const task = (await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Released copy',
        '--project',
        project,
      ],
    })).card.id as string
    const first = (await source.owner({
      args: [
        'task',
        'start',
        task,
      ],
    })).agent.folder as string
    await source.owner({
      args: [
        'task',
        'copy',
        task,
        'remove',
        '--safe',
      ],
    })
    await source.owner({
      args: [
        'task',
        'detach',
        task,
      ],
    })
    appendFileSync(
      join(
        project,
        '.git',
        'info',
        'exclude',
      ),
      '\npackages/\n',
    )
    const nested = join(
      first,
      'packages',
      'app',
    )
    mkdirSync(
      nested,
      { recursive: true },
    )
    const other = (await peer.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Nested worker',
        '--folder',
        nested,
      ],
    })).card.id as string
    await peer.owner({
      args: [
        'task',
        'start',
        other,
      ],
    })
    const worker = await peer.agent({ cwd: nested })
    const next = (await source.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Another copy',
        '--project',
        project,
      ],
    })).card.id as string
    expect((await source.owner({
      args: [
        'task',
        'start',
        next,
      ],
    })).agent.folder).not.toBe(first)
    expect(worker.closed).toBe(false)
    expect((await peer.task({ key: other })).worker).toBe(`claude-code:${worker.id}`)
  },
)

test(
  'copy reuse refuses a linked active checkout before restarting its worker',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
      name: 'active-copy-link',
    })
    const task = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Active copy link',
        '--project',
        project,
      ],
    })).card.id as string
    const first = (await titan.owner({
      args: [
        'task',
        'start',
        task,
      ],
    })).agent.folder as string
    await titan.owner({
      args: [
        'task',
        'stop',
        task,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'detach',
        task,
      ],
    })
    const parked = join(
      titan.folder({ name: 'parked-active-copy' }),
      'checkout',
    )
    git({
      cwd: project,
      args: [
        'worktree',
        'move',
        first,
        parked,
      ],
    })
    linkCopyFolder(
      parked,
      first,
      'dir',
    )

    try {
      expect((await titan.ownerRefused({
        args: [
          'task',
          'start',
          task,
        ],
      })).code).toBe('CONFLICT')
    } finally {
      unlinkCopyFolder(first)
      git({
        cwd: project,
        args: [
          'worktree',
          'move',
          parked,
          first,
        ],
      })
    }
  },
)

const startCopyTask = async ({
  titan,
  project,
  key,
}: {
  titan: Titan
  project: string
  key: string
}) => {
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
  const folder = (await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })).agent.folder as string
  const worker = await titan.agent({ cwd: folder })
  await until({
    what: `${key}'s first turn`,
    check: () => worker.answered === 1,
  })

  return folder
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
})).task.copy as TaskCopy

const linksOf = async ({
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
})).task.links as Link[]

test(
  'a finished task keeps its copy while an inner worktree has uncommitted or unlanded work and removes both after landing',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
      name: 'inner-worktree',
    })
    const copy = await startCopyTask({
      titan,
      project,
      key: 'outer',
    })
    const inner = join(
      copy,
      '.claude',
      'worktrees',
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
        inner,
      ],
    })
    writeFileSync(
      join(
        inner,
        'side.txt',
      ),
      'side\n',
    )
    await titan.owner({
      args: [
        'outcome',
        'outer',
        'done',
      ],
    })
    await until({
      what: 'the copy to be kept for the inner worktree',
      check: async () => (await copyOf({
        titan,
        key: 'outer',
      })).state === 'flagged',
    })
    expect((await copyOf({
      titan,
      key: 'outer',
    })).reason).toContain(`${realpathSync(inner)} inside it is not safe to remove: it has uncommitted changes`)

    for (const args of [
      [
        'add',
        '.',
      ],
      [
        'commit',
        '-q',
        '-m',
        'Side work',
      ],
    ]) {
      git({
        cwd: inner,
        args,
      })
    }

    await othrys.restart()
    await until({
      what: 'the inner worktree to be kept for its unlanded commit',
      check: async () => {
        const saved = await copyOf({
          titan,
          key: 'outer',
        })

        return saved.state === 'flagged'
          && saved.reason?.includes(realpathSync(inner)) === true
          && !saved.reason.includes('uncommitted changes')
      },
    })
    expect(existsSync(inner)).toBe(true)

    git({
      cwd: inner,
      args: [
        'push',
        '-q',
        'origin',
        'HEAD:main',
      ],
    })
    await othrys.restart()
    await until({
      what: 'the landed copy and its inner worktree to be removed',
      check: async () => (await copyOf({
        titan,
        key: 'outer',
      })).state === 'removed',
    })
    expect(existsSync(inner)).toBe(false)
    expect(existsSync(copy)).toBe(false)
  },
)

test(
  'a copy is removed as safe only once its work is committed and landed, and a squash merge lands it only for its own branch, repository and commits',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
    })
    const origin = 'https://github.com/o/shop.git'

    for (const [
      key,
      value,
    ] of [
        [
          'remote.origin.url',
          origin,
        ],
        [
          `url.${project}.git.insteadOf`,
          origin,
        ],
      ] as const) {
      git({
        cwd: project,
        args: [
          'config',
          key,
          value,
        ],
      })
    }

    const copy = await startCopyTask({
      titan,
      project,
      key: 'squashed',
    })

    const commitAll = ({
      cwd,
      message,
    }: {
      cwd: string
      message: string
    }) => {
      git({
        cwd,
        args: [
          'add',
          '.',
        ],
      })
      git({
        cwd,
        args: [
          'commit',
          '-q',
          '-m',
          message,
        ],
      })

      return git({
        cwd,
        args: [
          'rev-parse',
          'HEAD',
        ],
      })
    }

    const removal = [
      'task',
      'copy',
      'squashed',
      'remove',
      '--safe',
    ]

    const copyState = async () => (await copyOf({
      titan,
      key: 'squashed',
    })).state

    const expectKept = async () => {
      expect((await titan.ownerRefused({ args: removal })).code).toBe('CONFLICT')
      expect(await copyState()).toBe('active')
    }

    writeFileSync(
      join(
        copy,
        'cart.txt',
      ),
      'cart\n',
    )
    await expectKept()
    const head = commitAll({
      cwd: copy,
      message: 'Add the cart',
    })
    await expectKept()

    const branch = git({
      cwd: copy,
      args: [
        'branch',
        '--show-current',
      ],
    })
    git({
      cwd: project,
      args: [
        'merge',
        '-q',
        '--squash',
        branch,
      ],
    })
    const mergeCommit = commitAll({
      cwd: project,
      message: 'Add the cart (#401)',
    })
    git({
      cwd: project,
      args: [
        'push',
        '-q',
        'origin',
        'main',
      ],
    })

    const linkMerged = async ({
      repository = 'shop',
      number,
      from = branch,
    }: {
      repository?: string
      number: number
      from?: string
    }) => {
      const folder = join(
        github,
        'o',
        repository,
      )
      mkdirSync(
        folder,
        { recursive: true },
      )
      writeRecord({
        file: join(
          folder,
          `${number}.json`,
        ),
        content: JSON.stringify({
          state: 'merged',
          head,
          branch: from,
          mergeCommit,
        }),
      })
      const url = `https://github.com/o/${repository}/pull/${number}`
      await titan.owner({
        args: [
          'link',
          'squashed',
          '--url',
          url,
        ],
      })
      await until({
        what: `${url} to read as merged`,
        check: async () => (await linksOf({
          titan,
          key: 'squashed',
        })).some(link => link.url === url && link.state === 'merged'),
      })
    }

    await linkMerged({
      number: 400,
      from: 'another-branch',
    })
    await expectKept()
    await linkMerged({
      repository: 'other',
      number: 401,
    })
    await expectKept()
    await linkMerged({ number: 401 })

    writeFileSync(
      join(
        copy,
        'later.txt',
      ),
      'later\n',
    )
    commitAll({
      cwd: copy,
      message: 'Work after the merge',
    })
    await expectKept()
    git({
      cwd: copy,
      args: [
        'reset',
        '-q',
        '--hard',
        head,
      ],
    })
    await titan.owner({ args: removal })
    expect(await copyState()).toBe('removed')
  },
)

test(
  'branch discovery asks GitHub once for every due copy of a repository, links each task to its own pull request but never to a fork’s, and sees a copy change to a branch and a repository named only with digits',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'pr',
    })

    const publish = ({
      repository = 'shop',
      number,
      branch,
      sourceOwner,
    }: {
      repository?: string
      number: number
      branch: string
      sourceOwner?: string
    }) => {
      const folder = join(
        github,
        'o',
        repository,
      )
      mkdirSync(
        folder,
        { recursive: true },
      )
      writeRecord({
        file: join(
          folder,
          `${number}.json`,
        ),
        content: JSON.stringify({
          state: 'open',
          branch,
          sourceOwner,
        }),
      })
    }

    const startTask = async ({ key }: { key: string }) => {
      const cwd = await startCopyTask({
        titan,
        project,
        key,
      })

      return {
        key,
        cwd,
        branch: git({
          cwd,
          args: [
            'branch',
            '--show-current',
          ],
        }),
      }
    }

    const first = await startTask({ key: 'discover-first' })
    const second = await startTask({ key: 'discover-second' })
    const links = async ({ key }: { key: string }) => (await linksOf({
      titan,
      key,
    })).map(link => link.url)
    const linked = async ({
      key,
      url,
    }: {
      key: string
      url: string
    }) => await until({
      what: `${key} to be linked to ${url}`,
      check: async () => (await links({ key })).includes(url),
    })

    publish({
      number: 300,
      branch: first.branch,
      sourceOwner: 'fork',
    })
    publish({
      number: 301,
      branch: first.branch,
    })
    publish({
      number: 302,
      branch: second.branch,
    })
    git({
      cwd: project,
      args: [
        'config',
        'remote.origin.url',
        'https://github.com/o/shop.git',
      ],
    })
    await othrys.restart()
    await linked({
      key: first.key,
      url: 'https://github.com/o/shop/pull/301',
    })
    await linked({
      key: second.key,
      url: 'https://github.com/o/shop/pull/302',
    })
    expect(await links(first)).toEqual(['https://github.com/o/shop/pull/301'])

    const searches = readFileSync(
      join(
        github,
        'calls.jsonl',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line) as string[])
      .filter(args => args.some(arg => arg.includes('pullRequests(')))
    const asksFor = ({
      args,
      branch,
    }: {
      args: string[]
      branch: string
    }) => args.some(arg => arg.endsWith(`=${branch}`))
    expect(asksFor({
      args: searches.find(args => asksFor({
        args,
        branch: first.branch,
      }))!,
      branch: second.branch,
    })).toBe(true)

    publish({
      number: 303,
      branch: '1234',
    })
    git({
      cwd: first.cwd,
      args: [
        'checkout',
        '-q',
        '-b',
        '1234',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        first.key,
      ],
    })
    await linked({
      key: first.key,
      url: 'https://github.com/o/shop/pull/303',
    })

    publish({
      repository: '2048',
      number: 304,
      branch: '1234',
    })
    git({
      cwd: project,
      args: [
        'config',
        'remote.origin.url',
        'https://github.com/o/2048.git',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        first.key,
      ],
    })
    await linked({
      key: first.key,
      url: 'https://github.com/o/2048/pull/304',
    })
  },
)

const loggedLines = () => logFiles().flatMap(file => readFileSync(
  file.path,
  'utf8',
).trim()
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line)))

const UNCOMMITTED = 'it has uncommitted changes'
const CLI = join(
  import.meta.dirname,
  '../../dist/cli/othrys.js',
)

const keptCopies = async ({
  titan,
  keys,
}: {
  titan: Titan
  keys: string[]
}) => {
  const copies: {
    id: string
    path: string
  }[] = []

  for (const key of keys) {
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        `Keep ${key}`,
        '--key',
        key,
        '--project',
        'shop',
      ],
    })
    const path = (await titan.owner({
      args: [
        'task',
        'start',
        key,
      ],
    })).agent.folder as string
    writeFileSync(
      join(
        path,
        'draft.txt',
      ),
      'draft\n',
    )
    await titan.owner({
      args: [
        'outcome',
        key,
        'done',
      ],
    })
    copies.push({
      id: (await titan.task({ key })).id as string,
      path,
    })
  }

  await until({
    what: 'the finished copies to be kept',
    check: () => copies.every(({ id }) =>
      loadTitan({ titanId: titan.id }).state.cards[id]?.copy?.reason === UNCOMMITTED),
  })

  return copies
}

test(
  'a task started while Othrys checks a spare copy waits for it and gets that copy',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    const create = async ({ title }: { title: string }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        title,
        '--project',
        'shop',
      ],
    })).card.id as string
    const start = async ({ task }: { task: string }) => (await titan.owner({
      args: [
        'task',
        'start',
        task,
      ],
    })).agent.folder as string
    const older = await create({ title: 'Older' })
    const spare = await start({ task: older })
    await titan.owner({
      args: [
        'outcome',
        older,
        'done',
      ],
    })
    await until({
      what: 'the finished task gives its copy back',
      check: () => loadTitan({ titanId: titan.id }).state.cards[older]?.copy?.state === 'removed',
    })
    const newer = await create({ title: 'Newer' })
    const bin = titan.folder({ name: 'held-check' })
    let gate: Awaited<ReturnType<typeof pauseGit>> | undefined

    try {
      await othrys.restart({
        whileStopped: async () => {
          gate = await pauseGit({
            cwd: spare,
            bin,
          })
        },
      })
      await gate!.entered
      const starting = start({ task: newer })
      await until({
        what: 'the start to reach its choice of a copy',
        check: () => git({
          cwd: project,
          args: [
            'branch',
            '--list',
            '*newer*',
          ],
        }) !== '',
      })
      gate!.release()
      expect(await starting).toBe(spare)
    } finally {
      await gate?.close()
    }
  },
)

test(
  'a server asked to stop while Git hangs exits, names the unfinished work in its log and leaves the copy whole',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const [copy] = await keptCopies({
      titan,
      keys: ['stuck'],
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"logs":"on"}',
      ],
    })
    const bin = titan.folder({ name: 'held-git' })
    await othrys.stop()
    const gate = await pauseGit({
      cwd: copy!.path,
      bin,
    })
    const server = spawn(
      process.execPath,
      [
        CLI,
        'serve',
        '--port',
        '0',
      ],
      {
        env: { ...process.env },
        stdio: [
          'ignore',
          'pipe',
          'ignore',
        ],
      },
    )

    try {
      const [[held]] = await Promise.all([
        gate.entered as Promise<[Socket]>,
        once(
          server.stdout,
          'data',
        ),
      ])
      let gitEnded = false
      held.once(
        'close',
        () => {
          gitEnded = true
        },
      )
      const exited = once(
        server,
        'exit',
      )
      server.kill('SIGTERM')
      const [code] = await exited
      expect({
        code,
        gitEnded,
      }).toEqual({
        code: 0,
        gitEnded: false,
      })
    } finally {
      server.kill('SIGKILL')
      await gate.close()
    }

    const stop = loggedLines().filter(line => line.pid === server.pid && [
      'server.stop',
      'titan.close',
    ].includes(line.operation))
    expect(stop).toMatchObject([
      {
        operation: 'server.stop',
        status: 'started',
      },
      {
        operation: 'titan.close',
        status: 'gave-up',
        titanId: titan.id,
        name: 'copy cleanup',
      },
      {
        operation: 'server.stop',
        status: 'finished',
      },
    ])
    expect(readFileSync(
      join(
        copy!.path,
        'draft.txt',
      ),
      'utf8',
    )).toBe('draft\n')
  },
)

test(
  'work a stopped server left running cannot open the home again, and the next server can',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const [copy] = await keptCopies({
      titan,
      keys: ['left-running'],
    })
    const bin = titan.folder({ name: 'held-git' })
    await othrys.stop()
    const gate = await pauseGit({
      cwd: copy!.path,
      bin,
    })

    try {
      await othrys.start()
      await gate.entered
      await othrys.stop()
      expect(() => nativeHome()).toThrowError(expect.objectContaining({ code: 'STORE_CLOSED' }))
    } finally {
      await gate.close()
    }

    await othrys.start()
    const { cards } = nativeHome().read({ titan: titan.id }).state
    expect(cards[copy!.id]?.copy?.path).toBe(copy!.path)
  },
)

test(
  'a copy cleanup starts on no further copy once the server is closing',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const copies = await keptCopies({
      titan,
      keys: [
        'first',
        'second',
      ],
    })
    await othrys.stop()
    await closeNativeHomes()

    for (const { path } of copies) {
      for (const args of [
        [
          'add',
          'draft.txt',
        ],
        [
          'commit',
          '-q',
          '-m',
          'Draft',
        ],
      ]) {
        git({
          cwd: path,
          args,
        })
      }
    }

    const unchecked = () => {
      const { cards } = loadTitan({ titanId: titan.id }).state

      return copies.filter(({ id }) => cards[id]?.copy?.reason === UNCOMMITTED)
    }

    // The server starts closing while the first copy is being checked.
    await settleDone({
      titanId: titan.id,
      recheckKeptCopies: true,
      active: () => unchecked().length === copies.length,
    })
    expect(unchecked()).toHaveLength(1)
  },
)

test(
  'a server killed while it removes a copy leaves the copy gone, and the next start deletes the rest',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const [copy] = await keptCopies({
      titan,
      keys: ['cut'],
    })
    const bin = titan.folder({ name: 'slow-git' })
    const innerRemoved = join(
      bin,
      'inner-removed',
    )
    const deleting = join(
      bin,
      'deleting',
    )
    await othrys.stop()
    rmSync(join(
      copy!.path,
      'draft.txt',
    ))
    // A copy with a worktree inside is removed with it instead of kept as a spare.
    git({
      cwd: copy!.path,
      args: [
        'worktree',
        'add',
        '-q',
        '--detach',
        join(
          copy!.path,
          'inner',
        ),
      ],
    })
    // Git removes the inner worktree, then has begun deleting the copy itself when the kill comes.
    writeFileSync(
      join(
        bin,
        'git',
      ),
      `#!/bin/sh
case "$*" in
  *'worktree remove'*)
    if ! mkdir '${innerRemoved}' 2>/dev/null && [ ! -d '${deleting}' ]; then
      for folder; do :; done
      rm "$folder/.git"
      mkdir '${deleting}'
      sleep 60
    fi
    ;;
esac
PATH='${process.env.PATH}' exec git "$@"
`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${process.env.PATH}`
    const server = spawn(
      process.execPath,
      [
        CLI,
        'serve',
        '--port',
        '0',
      ],
      {
        env: { ...process.env },
        detached: true,
        stdio: 'ignore',
      },
    )
    const exited = once(
      server,
      'exit',
    )

    try {
      await until({
        what: 'Git to be deleting the copy',
        check: () => existsSync(deleting),
      })
    } finally {
      // launchd kills the whole process group of a stopped service.
      process.kill(
        -server.pid!,
        'SIGKILL',
      )
      await exited
    }

    const leftovers = () => readdirSync(dirname(copy!.path)).filter(name => name.endsWith('.removing'))
    expect(existsSync(copy!.path)).toBe(false)
    expect(leftovers()).toHaveLength(1)

    await othrys.start()
    await until({
      what: 'the next start to delete the rest and show the copy as removed',
      check: () => leftovers().length === 0
        && loadTitan({ titanId: titan.id }).state.cards[copy!.id]?.copy?.state === 'removed',
    })
  },
)

test(
  'a copy that gets unsaved work after its landing check is not removed',
  async () => {
    const titan = await othrys.titan()
    await createProject({
      titan,
      landing: 'branch',
    })
    const [copy] = await keptCopies({
      titan,
      keys: ['late-work'],
    })
    const { cards } = loadTitan({ titanId: titan.id }).state
    expect(await removeCopy({
      copy: cards[copy!.id]!.copy!,
      force: false,
      checkedHead: git({
        cwd: copy!.path,
        args: [
          'rev-parse',
          'HEAD',
        ],
      }),
    })).toContain('could not remove')
    expect(readFileSync(
      join(
        copy!.path,
        'draft.txt',
      ),
      'utf8',
    )).toBe('draft\n')
  },
)

test(
  'a copy the server was killed while checking for removal is back in its place, with its work, after the next start',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    const [copy] = await keptCopies({
      titan,
      keys: ['half-checked'],
    })
    await othrys.stop()
    const checking = `${copy!.path}.${randomUUID()}.checking`
    git({
      cwd: project,
      args: [
        'worktree',
        'move',
        copy!.path,
        checking,
      ],
    })
    await othrys.start()
    await until({
      what: 'the next start to put the copy back',
      check: () => existsSync(join(
        copy!.path,
        'draft.txt',
      )),
    })
    expect(existsSync(checking)).toBe(false)
    expect(git({
      cwd: project,
      args: [
        'worktree',
        'list',
      ],
    })).toContain(`${copy!.path} `)
    // The command refuses while the cleanup of this start still holds the copy.
    const kept = await until({
      what: 'the cleanup to finish with the copy',
      check: async () => {
        try {
          return (await titan.owner({
            args: [
              'task',
              'copy',
              'half-checked',
            ],
          })).copy
        } catch {
          return undefined
        }
      },
    })
    expect(kept).toMatchObject({
      state: 'flagged',
      reason: UNCOMMITTED,
    })
  },
)

test(
  'a task in a project without a commit says so, and starts once there is one',
  async () => {
    const titan = await othrys.titan()
    const path = titan.folder({ name: 'brand-new' })
    git({
      cwd: path,
      args: [
        'init',
        '--quiet',
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'First task',
        '--key',
        'first-task',
        '--project',
        'brand-new',
      ],
    })
    const start = [
      'task',
      'start',
      'first-task',
    ]

    expect(await titan.ownerRefused({ args: start })).toMatchObject({
      code: 'COPY_FAILED',
      error: expect.stringContaining('brand-new has no commit yet'),
    })

    git({
      cwd: path,
      args: [
        'commit',
        '--quiet',
        '--allow-empty',
        '--message',
        'first',
      ],
    })
    expect(await titan.owner({ args: start })).toMatchObject({ agent: { harness: 'claude' } })
  },
)

test(
  'a task in a project whose origin is empty says so',
  async () => {
    const titan = await othrys.titan()
    const origin = titan.folder({ name: 'empty-origin' })
    const path = titan.folder({ name: 'pushed-later' })
    git({
      cwd: origin,
      args: [
        'init',
        '--quiet',
        '--bare',
      ],
    })
    git({
      cwd: path,
      args: [
        'init',
        '--quiet',
      ],
    })
    git({
      cwd: path,
      args: [
        'remote',
        'add',
        'origin',
        origin,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        path,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'First task',
        '--key',
        'first-task',
        '--project',
        'pushed-later',
      ],
    })

    expect(await titan.ownerRefused({
      args: [
        'task',
        'start',
        'first-task',
      ],
    })).toMatchObject({
      code: 'COPY_FAILED',
      error: expect.stringContaining('pushed-later has no commit on its origin yet'),
    })
  },
)
