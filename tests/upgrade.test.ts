import { requestRestart } from '#upgrade/restart.ts'
import { restartNowCommand, stepWords, type UpgradeStepName } from '#upgrade/model.ts'
import { fixPrompt } from '#web-upgrade/fix-prompt.ts'
import { loadTitan } from '#core/store.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { startOthrys, until, type Titan, type Othrys } from './setup/othrys.ts'
import { building, git, upgradeFolder } from './setup/upgrade.ts'

let othrys: Othrys
let owner: Titan
let folder: ReturnType<typeof upgradeFolder>
let restarts = 0
const root = join(
  process.env.TMPDIR!,
  'upgrades',
)

beforeAll(async () => {
  mkdirSync(root)
  folder = upgradeFolder({ root })
  othrys = await startOthrys({
    upgradeRoot: folder.install,
    // A real restart replaces this process; the tests restart the server themselves.
    restart: () => {
      restarts++
    },
  })
  owner = await othrys.titan()
})

const follow = ({ channel }: { channel: 'canary' | 'stable' }) => owner.owner({
  args: [
    'settings',
    'set',
    '--json',
    JSON.stringify({ upgradeChannel: channel }),
  ],
})

beforeEach(async () => {
  folder.reset()
  restarts = 0
  await follow({ channel: 'canary' })
})

const upgrades = ({ titan }: { titan: Titan }) =>
  othrys.home().scopes[titan.id]?.state.upgrades ?? []

const upgradeNotice = () => othrys.home().upgrade

const milestone = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => loadTitan({ titanId: titan.id }).state.titanMessages?.find(message => message.id === `milestone:upgrade:${id}`)

const settled = ({
  titan,
  state,
}: {
  titan: Titan
  state: string
}) => until({
  what: `the upgrade to end ${state}`,
  check: () => upgrades({ titan }).find(upgrade => upgrade.state === state),
})

const upgrade = ({ titan }: { titan: Titan }) => titan.owner({
  args: [
    'titan',
    'send',
    '--text',
    '/upgrade',
  ],
})

test(
  'a failed install or build goes back to the previous commit and its build, while Titan keeps working',
  async () => {
    const titan = await othrys.titan()
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'keep working',
      reply: 'Still here.',
      partial: 'Still',
      hold: true,
    })
    const session = await titan.chat({ text: 'keep working' })
    const previous = folder.head()

    folder.publish({
      files: {
        'build.sh': building({
          version: 'broken',
          fail: true,
        }),
      },
      message: 'a build that fails',
    })
    await upgrade({ titan })
    const build = await settled({
      titan,
      state: 'failed',
    })
    expect(build).toMatchObject({
      failed: 'build',
      error: 'type error in build',
      rolledBack: true,
      from: previous,
    })
    expect(build.steps.map(step => [
      step.step,
      step.state,
    ])).toEqual([
      [
        'pull',
        'done',
      ],
      [
        'install',
        'done',
      ],
      [
        'build',
        'failed',
      ],
    ])
    expect(folder.head()).toBe(previous)
    expect(folder.built()).toBe('one')

    folder.publish({
      files: {
        'install.sh': 'echo "lockfile out of date" >&2; exit 1\n',
        'build.sh': building({ version: 'never built' }),
      },
      message: 'an install that fails',
    })
    await upgrade({ titan })
    const install = await until({
      what: 'the install to fail',
      check: () => upgrades({ titan }).find(upgrade => upgrade.failed === 'install' && upgrade.state === 'failed'),
    })
    expect(install.error).toBe('lockfile out of date')
    expect(install.steps.map(step => step.step)).toEqual([
      'pull',
      'install',
    ])
    expect(folder.head()).toBe(previous)
    expect(folder.built()).toBe('one')

    expect(restarts).toBe(0)
    expect(session.closed).toBe(false)
    turn.release()
    await until({
      what: 'Titan to finish its turn',
      check: () => session.answered === 1,
    })
  },
)

test(
  'Stop during a build goes back like a failed step, and Titan keeps running',
  async () => {
    const titan = await othrys.titan()
    const previous = folder.head()
    const gate = join(
      root,
      'build-may-finish',
    )
    folder.publish({
      files: {
        'build.sh': building({
          version: 'slow',
          wait: gate,
        }),
      },
      message: 'a slow build',
    })
    await upgrade({ titan })
    const running = await until({
      what: 'the build to run',
      check: () => upgrades({ titan }).find(operation =>
        operation.steps.some(step => step.step === 'build' && step.state === 'running')),
    })

    const conflict = await titan.ownerRefused({
      args: [
        'titan',
        ...restartNowCommand({ id: running.id }).args,
      ],
    })
    expect(conflict.error).toContain('Upgrade is not waiting to restart')

    const stopped = await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    expect(stopped.stopped).toBe('upgrade')
    const result = await settled({
      titan,
      state: 'stopped',
    })
    writeFileSync(
      gate,
      '',
    )
    expect(result.rolledBack).toBe(true)
    expect(folder.head()).toBe(previous)
    expect(folder.built()).toBe('one')
    expect(restarts).toBe(0)
  },
)

test.each([
  { command: '/upgrade' },
  { command: '/restart' },
])(
  'owner messages held by $command reach Titan once after the server restarts',
  async ({ command }) => {
    const titan = await othrys.titan()

    if (command === '/upgrade') {
      folder.publish({
        files: { 'build.sh': building({ version: 'restart-message' }) },
        message: 'restart with held chat',
      })
    }

    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        command,
      ],
    })
    await until({
      what: 'the server to request a restart',
      check: () => restarts === 1 && upgrades({ titan }).at(-1)?.state === 'restarting',
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('keep this across the restart'),
      reply: 'Received after restarting.',
    })
    const sent = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'keep this across the restart',
      ],
    })
    const received = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .filter(text => text.includes('keep this across the restart'))
    await until({
      what: 'the page to show the held owner message',
      check: () => othrys.home().scopes[titan.id]?.queue?.chat?.compactInputs
        ?.some(input => input.id === sent.message),
    })
    expect(received()).toHaveLength(0)
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
    await until({
      what: 'Titan to receive the held owner message after restart',
      check: () => received().length === 1,
    })
    await othrys.restart()
    await titan.chat({ text: 'confirm the held message stays delivered' })
    expect(received()).toHaveLength(1)
  },
)

test(
  'owner messages reach Titan during a build and wait during the restart',
  async ({ onTestFinished }) => {
    const titan = await othrys.titan()
    const gate = join(
      root,
      'chat-build-may-finish',
    )
    const finishBuild = () => writeFileSync(
      gate,
      '',
    )
    onTestFinished(finishBuild)
    folder.publish({
      files: {
        'build.sh': building({
          version: 'chat',
          wait: gate,
        }),
      },
      message: 'build while chatting',
    })
    await upgrade({ titan })
    await until({
      what: 'the gated build to run',
      check: () => upgrades({ titan }).at(-1)?.steps.some(step => step.step === 'build' && step.state === 'running'),
    })
    const buildQueue = await until({
      what: 'the page to see the running upgrade',
      check: () => {
        const chat = othrys.home().scopes[titan.id]?.queue.chat

        return chat?.upgradeRunning && chat
      },
    })
    expect(buildQueue.holding).toBe(false)
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'sent while building',
      reply: 'Heard during the build.',
      hold: true,
    })
    onTestFinished(() => {
      turn.release()
    })
    await titan.chat({ text: 'sent while building' })
    expect(upgrades({ titan }).at(-1)?.state).toBe('running')
    finishBuild()
    await settled({
      titan,
      state: 'waiting',
    })
    turn.release()
    await until({
      what: 'the server to request a restart',
      check: () => restarts === 1 && upgrades({ titan }).at(-1)?.state === 'restarting',
    })
    const sent = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'sent while restarting',
      ],
    })
    const restartQueue = await until({
      what: 'the page to show the held restart message',
      check: () => {
        const chat = othrys.home().scopes[titan.id]?.queue.chat

        return chat?.compactInputs.some(input => input.id === sent.message) && chat
      },
    })
    expect(restartQueue.holding).toBe(true)
    expect(restartQueue.started).not.toContain(sent.message)
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
  },
)

test(
  'a built upgrade waits for Titan\'s turn to end, restarts once, and the server comes back on the new build; a message sent while waiting reaches Titan once',
  async ({ onTestFinished }) => {
    const titan = await othrys.titan()
    const published = folder.publish({
      files: { 'build.sh': building({ version: 'two' }) },
      message: 'two',
    })
    await othrys.restart()
    await until({
      what: 'the page to hear of the newer main',
      check: () => upgradeNotice()?.available === true,
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'long task',
      reply: 'Long task done.',
      partial: 'Long',
      hold: true,
    })
    onTestFinished(() => {
      turn.release()
    })
    const session = await titan.chat({ text: 'long task' })

    await upgrade({ titan })
    await settled({
      titan,
      state: 'waiting',
    })
    expect(restarts).toBe(0)
    expect(folder.built()).toBe('two')

    othrys.claude.plan({
      titan: titan.id,
      text: 'sent during the upgrade',
      reply: 'Got it after the restart.',
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'sent during the upgrade',
      ],
    })
    turn.release()
    await until({
      what: 'the restart once the turn ended',
      check: () => restarts === 1,
    })
    await until({
      what: 'the chat to show the upgrade restarting',
      check: () => upgrades({ titan }).at(-1)?.state === 'restarting',
    })

    await othrys.restart()
    await until({
      what: 'the upgrade to finish after the restart',
      check: () => upgrades({ titan }).at(-1)?.state === 'done',
    })
    expect(folder.head()).toBe(published)
    expect(existsSync(join(
      folder.install,
      'dist',
      'cli',
      'othrys.js',
    ))).toBe(true)
    await until({
      what: 'Titan to get the message sent during the upgrade',
      check: () => othrys.claude.sessions.some(s => s.env.OTHRYS_TITAN === titan.id && s.received.some(text => text.endsWith('sent during the upgrade'))),
    })
    expect(othrys.claude.sessions.filter(s => s.env.OTHRYS_TITAN === titan.id)
      .flatMap(s => s.received)
      .filter(text => text.endsWith('sent during the upgrade'))).toHaveLength(1)
    expect(session.received.filter(text => text.endsWith('long task'))).toHaveLength(1)
    expect(restarts).toBe(1)
    await until({
      what: 'the page\'s upgrade notice to clear',
      check: () => upgradeNotice()?.available === false,
    })
  },
)

test(
  'upgrades keep feature and detached checkouts and save local edits with a restore command',
  async () => {
    for (const mode of [
      'main',
      'feature',
      'detached',
    ]) {
      folder.reset()
      const titan = await othrys.titan()
      const next = folder.publish({
        files: { 'build.sh': building({ version: mode }) },
        message: mode,
      })

      if (mode === 'feature') {
        git({
          cwd: folder.install,
          args: [
            'checkout',
            '-b',
            'feature',
          ],
        })
      } else if (mode === 'detached') {
        git({
          cwd: folder.install,
          args: [
            'checkout',
            '--detach',
          ],
        })
      }

      const local = 'echo saved local edit\n'
      const untracked = join(
        folder.install,
        'local-notes.txt',
      )
      writeFileSync(
        untracked,
        'Keep these untracked notes',
      )
      writeFileSync(
        join(
          folder.install,
          'build.sh',
        ),
        local,
      )
      await upgrade({ titan })
      const built = await until({
        what: 'the upgrade build to settle',
        check: () => upgrades({ titan }).find(operation => [
          'restarting',
          'failed',
          'refused',
          'current',
        ].includes(operation.state)),
      })
      expect(built.state).toBe('restarting')
      await othrys.restart()
      const result = await settled({
        titan,
        state: 'done',
      })
      expect(folder.head()).toBe(next)
      const notices = result.reasons?.join(' ') ?? ''
      expect(notices).toContain('git stash apply')

      if (mode !== 'main') {
        expect(notices).toContain(mode === 'detached' ? 'Detached HEAD' : 'feature')
      }

      expect(git({
        cwd: folder.install,
        args: [
          'show',
          'refs/stash:build.sh',
        ],
      })).toBe(local.trim())
      const stash = /Saved local work as ([0-9a-f]+)/.exec(notices)?.[1]
      expect(stash).toBeDefined()
      const restored = spawnSync(
        'git',
        [
          'stash',
          'apply',
          String(stash),
        ],
        {
          cwd: folder.install,
          encoding: 'utf8',
        },
      )
      expect(restored.stdout + restored.stderr).toContain('build.sh')
      expect(readFileSync(
        untracked,
        'utf8',
      )).toBe('Keep these untracked notes')
      const branch = git({
        cwd: folder.install,
        args: [
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ],
      })
      expect(branch).toBe(mode === 'detached' ? 'HEAD' : mode)
    }
  },
)

test(
  'a built upgrade also waits while a worker on another Titan is mid-turn, and restarts once that turn ends',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const workerFolder = other.folder({ name: 'busy' })
    await other.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Long job',
        '--key',
        'busy',
        '--folder',
        workerFolder,
      ],
    })
    const turn = othrys.claude.plan({
      titan: other.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      reply: 'Job done.',
      partial: 'Job',
      hold: true,
    })
    await other.owner({
      args: [
        'task',
        'start',
        'busy',
      ],
    })
    const worker = await other.agent({ cwd: workerFolder })
    folder.publish({
      files: { 'build.sh': building({ version: 'three' }) },
      message: 'three',
    })

    await upgrade({ titan })
    await until({
      what: 'the finished build to wait for the worker',
      check: () => {
        const upgrade = upgrades({ titan }).at(-1)

        return upgrade?.state === 'waiting' && upgrade.steps.some(step => step.step === 'build' && step.state === 'done')
      },
    })
    expect(upgrades({ titan }).at(-1)?.state).toBe('waiting')
    expect(worker.answered).toBe(0)
    expect(restarts).toBe(0)

    turn.release()
    await until({
      what: 'the restart once the worker\'s turn ended',
      check: () => restarts === 1,
    })
    expect(worker.answered).toBe(1)
  },
)

test(
  'Restart now on a built upgrade restarts at once while a worker is still mid-turn',
  async ({ onTestFinished }) => {
    const titan = await othrys.titan()
    const workerFolder = titan.folder({ name: 'busy' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Long job',
        '--key',
        'busy',
        '--folder',
        workerFolder,
      ],
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      reply: 'Job done.',
      partial: 'Job',
      hold: true,
    })
    onTestFinished(() => {
      turn.release()
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'busy',
      ],
    })
    const worker = await titan.agent({ cwd: workerFolder })
    folder.publish({
      files: { 'build.sh': building({ version: 'now' }) },
      message: 'now',
    })

    await upgrade({ titan })
    const waiting = await settled({
      titan,
      state: 'waiting',
    })
    const page = await titan.page()

    try {
      const missingId = await titan.ownerRefused({
        args: [
          'titan',
          'upgrade',
          '--now',
        ],
      })
      expect(missingId.error).toContain('--event-id')

      const wrongId = await titan.ownerRefused({
        args: [
          'titan',
          ...restartNowCommand({ id: 'unknown-upgrade' }).args,
        ],
      })
      expect(wrongId.error).toContain('Upgrade not found')
      expect(upgrades({ titan })).toEqual([waiting])
      const answer = await page.send(restartNowCommand({ id: waiting.id }))
      expect(answer.type).toBe('receipt')
      await until({
        what: 'the restart on Restart now',
        check: () => restarts === 1 && upgrades({ titan }).some(operation =>
          operation.id === waiting.id && operation.state === 'restarting'),
      })
      expect(worker.answered).toBe(0)
      const retry = await titan.owner({
        args: [
          'titan',
          ...restartNowCommand({ id: waiting.id }).args,
        ],
      })
      expect(retry).toMatchObject({
        id: waiting.id,
        upgrade: 'restarting',
      })
    } finally {
      page.close()
    }

    await othrys.restart()
    const done = await settled({
      titan,
      state: 'done',
    })
    const retry = await titan.owner({
      args: [
        'titan',
        ...restartNowCommand({ id: waiting.id }).args,
      ],
    })
    expect(retry).toMatchObject({
      id: done.id,
      upgrade: 'done',
    })
    expect(upgrades({ titan })).toEqual([done])
  },
)

test(
  'an interrupted legacy upgrade keeps its original commit and saved local work when it resumes',
  async () => {
    const titan = await othrys.titan()
    const previous = folder.head()
    const next = folder.publish({
      files: { 'build.sh': building({ version: 'resumed' }) },
      message: 'finish interrupted upgrade',
    })
    writeFileSync(
      join(
        folder.install,
        'build.sh',
      ),
      'echo saved local work\n',
    )
    git({
      cwd: folder.install,
      args: [
        'stash',
        'push',
        '-m',
        'saved before interrupted upgrade',
      ],
    })
    const saved = git({
      cwd: folder.install,
      args: [
        'rev-parse',
        'refs/stash',
      ],
    })
    git({
      cwd: folder.install,
      args: [
        'fetch',
        'origin',
        'main',
      ],
    })
    git({
      cwd: folder.install,
      args: [
        'merge',
        '--ff-only',
        'FETCH_HEAD',
      ],
    })
    const marker = join(
      folder.install,
      git({
        cwd: folder.install,
        args: [
          'rev-parse',
          '--git-path',
          'othrys-upgrade-from',
        ],
      }),
    )
    writeFileSync(
      marker,
      JSON.stringify({
        from: previous,
        stashes: [saved],
      }),
    )
    expect(folder.built()).toBe('one')

    await upgrade({ titan })
    const result = await settled({
      titan,
      state: 'restarting',
    })
    expect(result).toMatchObject({
      from: previous,
      to: next,
    })
    expect(result.reasons?.join(' ')).toContain(`Saved local work as ${saved}`)
    expect(folder.built()).toBe('resumed')
    expect(git({
      cwd: folder.install,
      args: [
        'show',
        `${saved}:build.sh`,
      ],
    })).toBe('echo saved local work')
    expect(existsSync(marker)).toBe(false)
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
  },
)

test(
  'a detached restart imports an installation path containing a fragment character',
  async () => {
    const install = join(
      root,
      'C# install',
    )
    mkdirSync(
      join(
        install,
        'dist',
        'upgrade',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        install,
        'package.json',
      ),
      JSON.stringify({ type: 'module' }),
    )
    const marker = join(
      install,
      'restarted',
    )
    writeFileSync(
      join(
        install,
        'dist',
        'upgrade',
        'restart.js',
      ),
      `import { writeFileSync } from 'node:fs'; export function restartOthrys() { writeFileSync(${JSON.stringify(marker)}, 'restarted') }`,
    )
    await requestRestart({ root: install })
    expect(readFileSync(
      marker,
      'utf8',
    )).toBe('restarted')
  },
)

test(
  'stable upgrades show the latest release and canary upgrades count merges since that release',
  async () => {
    const titan = await othrys.titan()
    const previous = folder.head()
    const two = folder.publish({
      files: { 'build.sh': building({ version: 'two' }) },
      message: 'two',
    })

    await follow({ channel: 'stable' })
    const localNotes = join(
      folder.install,
      'local-notes.txt',
    )
    writeFileSync(
      localNotes,
      'Keep this file in the checkout',
    )
    await upgrade({ titan })
    const unreleased = await settled({
      titan,
      state: 'failed',
    })
    expect(unreleased.error).toContain('no release tag')
    expect(folder.head()).toBe(previous)
    expect(readFileSync(
      localNotes,
      'utf8',
    )).toBe('Keep this file in the checkout')
    expect(upgradeNotice()).toBeNull()

    const three = folder.publish({
      files: { 'build.sh': building({ version: 'three' }) },
      message: 'three',
    })
    folder.publish({
      files: { 'build.sh': building({ version: 'direct commit' }) },
      message: 'commit directly to main after the release',
    })
    const four = folder.publish({
      files: { 'build.sh': building({ version: 'four' }) },
      message: 'four, merged after the last release',
      mergePullRequest: true,
    })
    folder.release({
      tag: 'v0.9.0',
      commit: two,
    })
    folder.release({
      tag: 'v0.10.0',
      commit: three,
      annotated: true,
    })
    await othrys.restart()
    await until({
      what: 'the page to hear of the new release',
      check: () => upgradeNotice()?.available === true,
    })

    await upgrade({ titan })
    const released = await settled({
      titan,
      state: 'restarting',
    })
    expect(released.to).toBe(three)
    expect(folder.head()).toBe(three)
    expect(folder.built()).toBe('three')
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
    expect(milestone({
      titan,
      id: released.id,
    })).toMatchObject({
      text: 'Upgraded to v0.10.0',
      commit: three.slice(
        0,
        7,
      ),
    })
    await until({
      what: 'the hint to clear on the newest release',
      check: () => upgradeNotice()?.available === false,
    })

    await follow({ channel: 'canary' })
    await until({
      what: 'the hint to show main\'s newer commit',
      check: () => upgradeNotice()?.available === true,
    })

    await upgrade({ titan })
    const canary = await settled({
      titan,
      state: 'restarting',
    })
    await othrys.restart()
    expect(folder.head()).toBe(four)
    await settled({
      titan,
      state: 'done',
    })
    expect(milestone({
      titan,
      id: canary.id,
    })?.text).toBe('Upgraded to v0.10.1-canary.1')

    await follow({ channel: 'stable' })
    await until({
      what: 'the stable hint to stay clear on a newer checkout',
      check: () => upgradeNotice()?.available === false,
    })
    await upgrade({ titan })
    const current = await settled({
      titan,
      state: 'current',
    })
    expect(current.to).toBe(four)
    expect(folder.head()).toBe(four)
    expect(folder.built()).toBe('four')
  },
)

test(
  'Titan upgrades from the CLI by pulling, installing, building and restarting, and after the restart only a worker with background jobs is told to restart them',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for poller'),
      reply: 'Polling in the background.',
      background: ['lavish-poll'],
    })
    await titan.startTask({ key: 'poller' })
    const { worker } = await titan.startTask({ key: 'quiet' })
    folder.publish({
      files: { 'build.sh': building({ version: 'from the CLI' }) },
      message: 'from the CLI',
    })
    expect((await titan.as({ session: worker }).refused({
      args: [
        'titan',
        'upgrade',
      ],
    })).error).toContain('Only Titan or the owner')

    const args = [
      'titan',
      'upgrade',
      '--actor',
      'titan',
      '--event-id',
      'upgrade-with-worker-notice',
    ]
    const requested = await titan.owner({ args })
    const retried = await titan.owner({ args })
    expect(requested.id).toBe('upgrade-with-worker-notice')
    expect(retried.id).toBe(requested.id)
    const built = await settled({
      titan,
      state: 'restarting',
    })
    expect(built.steps.map(step => [
      step.step,
      step.state,
    ])).toEqual([
      [
        'pull',
        'done',
      ],
      [
        'install',
        'done',
      ],
      [
        'build',
        'done',
      ],
      [
        'restart',
        'running',
      ],
    ])

    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
    const cards = () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
    const notice = ({ key }: { key: string }) => cards().find(card => card.key === key)
      ?.steering?.find(message => message.text.includes('for an upgrade and stopped your background jobs'))
    const told = await until({
      what: 'the worker with a background job to be told',
      check: () => notice({ key: 'poller' }),
    })
    await until({
      what: 'the told worker to get its inbox notice',
      check: () => othrys.claude.sessions.some(session => session.cwd === titan.folder({ name: 'poller' })
        && session.received.some(text => text.includes(told.id))),
    })
    expect(notice({ key: 'quiet' })).toBeUndefined()
    await othrys.restart()
    const poller = cards().find(card => card.key === 'poller')
    expect(poller?.steering?.filter(message => message.text.includes('for an upgrade and stopped your background jobs')))
      .toHaveLength(1)
  },
)

test(
  'an upgrade recorded with a step this build no longer has shows the step by its plain name',
  () => {
    expect(stepWords({ step: 'backup' })).toEqual([
      'backup',
      'backup',
      'backup',
    ])
    expect(stepWords({ step: 'constructor' })).toEqual([
      'constructor',
      'constructor',
      'constructor',
    ])
    expect(stepWords({ step: 'build' })).toEqual([
      'Build',
      'Building',
      'Built',
    ])
    expect(fixPrompt({
      operation: {
        id: 'recorded-upgrade',
        state: 'failed',
        folder: '~/othrys',
        queuedAt: '2026-01-01T00:00:00.000Z',
        steps: [],
        failed: 'backup' as UpgradeStepName,
      },
    })).toContain('failed while backup:')
  },
)
