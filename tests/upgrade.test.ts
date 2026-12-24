import { runUpgrade, upgradeAvailable } from '#upgrade/runner.ts'
import { activatePendingBuild, activeBuildDirectory, pendingBuild } from '#upgrade/pending.ts'
import { othrysHome } from '#store/paths.ts'
import { requestRestart } from '#upgrade/restart.ts'
import { restartNowCommand, stepWords, type UpgradeStepName } from '#upgrade/model.ts'
import { fixPrompt } from '#web-upgrade/fix-prompt.ts'
import { loadTitan } from '#core/store.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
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
  const originalFetch = globalThis.fetch

  // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
  const fetchWithoutReleaseAssets: typeof fetch = async (
    input,
    init,
  ) => {
    if (String(input).startsWith('https://github.com/leonardourci/othrys/releases/download/')) {
      return new Response(
        null,
        { status: 404 },
      )
    }

    return originalFetch(
      input,
      init,
    )
  }

  vi.spyOn(
    globalThis,
    'fetch',
  ).mockImplementation(fetchWithoutReleaseAssets)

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

afterAll(() => vi.restoreAllMocks())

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
  'a canary upgrade succeeds when FETCH_HEAD is unavailable',
  async () => {
    const titan = await othrys.titan()
    const next = folder.publish({
      files: { 'build.sh': building({ version: 'without-fetch-head' }) },
      message: 'upgrade without FETCH_HEAD',
    })
    const fetchHead = join(
      folder.install,
      git({
        cwd: folder.install,
        args: [
          'rev-parse',
          '--git-path',
          'FETCH_HEAD',
        ],
      }),
    )
    rmSync(
      fetchHead,
      { force: true },
    )
    mkdirSync(fetchHead)

    try {
      await upgrade({ titan })
      await until({
        what: 'the upgrade to finish pulling and building',
        check: () => upgrades({ titan }).find(operation =>
          operation.state === 'restarting' || operation.state === 'failed'),
      })
      expect(upgrades({ titan }).at(-1)).toMatchObject({
        state: 'restarting',
        to: next,
      })
      expect(folder.head()).toBe(next)
      expect(folder.built()).toBe('without-fetch-head')
    } finally {
      rmSync(
        fetchHead,
        {
          recursive: true,
          force: true,
        },
      )
    }
  },
)

test(
  'canary follows the main commit whose tests passed, and main itself while origin has no such ref',
  async () => {
    const tested = folder.publish({
      files: { 'build.sh': building({ version: 'tested' }) },
      message: 'tested',
    })
    folder.publish({
      files: { 'build.sh': building({ version: 'untested' }) },
      message: 'untested',
    })
    folder.canary({ commit: folder.first })
    expect(await upgradeAvailable({
      root: folder.install,
      channel: 'canary',
    })).toMatchObject({ available: false })

    folder.canary({})
    expect(await upgradeAvailable({
      root: folder.install,
      channel: 'canary',
    })).toMatchObject({ available: true })

    folder.canary({ commit: tested })
    const titan = await othrys.titan()
    await upgrade({ titan })
    await until({
      what: 'the upgrade to finish pulling and building',
      check: () => upgrades({ titan }).find(operation =>
        operation.state === 'restarting' || operation.state === 'failed'),
    })
    expect(upgrades({ titan }).at(-1)).toMatchObject({
      state: 'restarting',
      to: tested,
    })
    expect(folder.head()).toBe(tested)
    expect(folder.built()).toBe('tested')

    folder.canary({ commit: folder.first })
    expect(await upgradeAvailable({
      root: folder.install,
      channel: 'canary',
    })).toMatchObject({ available: false })
  },
)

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

    folder.publish({
      files: {
        'install.sh': [
          'echo "Error: Build failed with 1 error: could not load dist/poleis/looks.js" >&2',
          ...Array.from(
            { length: 9 },
            (
              _,
              frame,
            ) => `echo "    at frame${frame} (build.js:${frame}:1)" >&2`,
          ),
          'echo "  errors: [Getter/Setter]" >&2',
          'exit 1',
          '',
        ].join('\n'),
      },
      message: 'an install that crashes with a long stack',
    })
    await upgrade({ titan })
    const crash = await until({
      what: 'the crashed install to fail',
      check: () => upgrades({ titan }).filter(upgrade => upgrade.failed === 'install' && upgrade.state === 'failed')[1],
    })
    expect(crash.error?.split('\n')[0]).toBe('Error: Build failed with 1 error: could not load dist/poleis/looks.js')
    expect(crash.error).toContain('errors: [Getter/Setter]')

    folder.publish({
      files: {
        'install.sh': [
          'echo "Error: build failed" >&2',
          ...Array.from(
            { length: 7 },
            (
              _,
              frame,
            ) => `echo "    at frame${frame} ${'x'.repeat(150)}" >&2`,
          ),
          'exit 1',
          '',
        ].join('\n'),
      },
      message: 'an install that crashes with long stack lines',
    })
    await upgrade({ titan })
    const longCrash = await until({
      what: 'the install with long stack lines to fail',
      check: () => upgrades({ titan }).filter(upgrade => upgrade.failed === 'install' && upgrade.state === 'failed')[2],
    })
    expect(longCrash.error?.split('\n')[0]).toBe('Error: build failed')
    expect(longCrash.error?.length).toBeLessThanOrEqual(1000)

    expect(restarts).toBe(0)
    expect(session.closed).toBe(false)
    turn.release()
    await until({
      what: 'Titan to finish its turn',
      check: () => session.answered === 1,
    })
  },
)

const inInstall = ({ path }: { path: string }) => join(
  folder.install,
  path,
)

const write = ({
  path,
  text,
}: {
  path: string
  text: string
}) => {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
}

const checkout = () => [
  folder.head(),
  git({
    cwd: folder.install,
    args: [
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--ignored',
    ],
  }),
  git({
    cwd: folder.install,
    args: [
      'stash',
      'list',
    ],
  }),
]

test(
  'an update that would write over untracked or ignored files fails before changing anything and names them',
  async () => {
    const titan = await othrys.titan()
    write({
      path: join(
        folder.authorCheckout,
        'tools',
        'skill.md',
      ),
      text: 'a tracked file in a folder\n',
    })
    folder.publish({
      files: {},
      message: 'a tracked folder',
    })
    git({
      cwd: folder.install,
      args: [
        'pull',
        '-q',
      ],
    })

    const exclude = inInstall({ path: '.git/info/exclude' })
    const excluded = readFileSync(
      exclude,
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      exclude,
      excluded,
    ))
    writeFileSync(
      exclude,
      'tools/worktrees/\n',
    )
    const local = {
      'tools/worktrees/agent/work.txt': 'ignored work',
      'tools/settings.local.json': 'untracked settings',
      'notes.txt': 'untracked notes',
      'new-folder': 'local file where the update needs a directory',
      'new-tree/settings.json': 'local file inside an untracked directory',
      'unrelated.txt': 'out of the way',
      'build.sh': building({ version: 'edited locally' }),
    }

    for (const [
      path,
      text,
    ] of Object.entries(local)) {
      write({
        path: inInstall({ path }),
        text,
      })
    }

    renameSync(
      join(
        folder.authorCheckout,
        'tools',
      ),
      join(
        folder.authorCheckout,
        'agents',
      ),
    )
    symlinkSync(
      'agents',
      join(
        folder.authorCheckout,
        'tools',
      ),
    )
    write({
      path: join(
        folder.authorCheckout,
        'new-folder',
        'skill.md',
      ),
      text: 'an incoming tracked file\n',
    })
    write({
      path: join(
        folder.authorCheckout,
        'new-tree',
        'settings.json',
      ),
      text: 'an incoming tracked file\n',
    })
    const next = folder.publish({
      files: { 'notes.txt': 'tracked notes\n' },
      message: 'a folder becomes a link',
    })
    const before = checkout()

    await upgrade({ titan })
    const blocked = await settled({
      titan,
      state: 'failed',
    })
    expect(blocked).toMatchObject({
      failed: 'pull',
      rolledBack: true,
    })
    expect(blocked.error?.split('\n').slice(1)
      .sort()).toEqual([
      'new-folder',
      'new-tree/settings.json',
      'notes.txt',
      'tools/settings.local.json',
      'tools/worktrees/agent/work.txt',
    ])
    expect(checkout()).toEqual(before)

    for (const [
      path,
      text,
    ] of Object.entries(local)) {
      expect(readFileSync(
        inInstall({ path }),
        'utf8',
      )).toBe(text)
    }

    for (const path of [
      'new-folder',
      'new-tree/settings.json',
      'notes.txt',
      'tools/worktrees',
      'tools/settings.local.json',
    ]) {
      rmSync(
        inInstall({ path }),
        { recursive: true },
      )
    }

    await upgrade({ titan })
    await settled({
      titan,
      state: 'restarting',
    })
    expect(folder.head()).toBe(next)
    expect(readFileSync(
      inInstall({ path: 'unrelated.txt' }),
      'utf8',
    )).toBe('out of the way')
    await othrys.restart()
  },
)

test.each([
  { changeTrackedFile: true },
  { changeTrackedFile: false },
])(
  'a pull that stops part-way restores the folder (incoming change to a tracked file: $changeTrackedFile)',
  async ({ changeTrackedFile }) => {
    const titan = await othrys.titan()
    const config = ({ args }: { args: string[] }) => git({
      cwd: folder.install,
      args: [
        'config',
        ...args,
      ],
    })
    config({
      args: [
        'filter.fail-checkout.smudge',
        'false',
      ],
    })
    config({
      args: [
        'filter.fail-checkout.required',
        'true',
      ],
    })
    onTestFinished(() => {
      config({
        args: [
          '--remove-section',
          'filter.fail-checkout',
        ],
      })
    })
    const incomingFiles: Record<string, string> = {
      '.gitattributes': 'zz-stops.txt filter=fail-checkout\n',
      'added.txt': 'new\n',
      'zz-stops.txt': 'never written\n',
    }

    if (changeTrackedFile) {
      incomingFiles['build.sh'] = building({ version: 'half' })
    }

    folder.publish({
      files: incomingFiles,
      message: 'a pull that stops',
    })
    const edit = building({ version: 'edited locally' })
    writeFileSync(
      inInstall({ path: 'build.sh' }),
      edit,
    )
    const [
      head,
      status,
    ] = checkout()

    await upgrade({ titan })
    const failed = await settled({
      titan,
      state: 'failed',
    })
    expect(failed).toMatchObject({
      failed: 'pull',
      rolledBack: true,
    })
    expect(checkout().slice(
      0,
      2,
    )).toEqual([
      head,
      status,
    ])
    expect(readFileSync(
      inInstall({ path: 'build.sh' }),
      'utf8',
    )).toBe(edit)
    expect(failed.reasons?.join(' ')).not.toContain('Saved local work')
  },
)

test(
  'an interrupted pull with unchanged HEAD restores the old checkout and its staged edits',
  async () => {
    const titan = await othrys.titan()
    const from = folder.head()
    const mergeTarget = folder.publish({
      files: { 'incoming.txt': 'incoming\n' },
      message: 'add an incoming file',
    })
    const edit = building({ version: 'staged locally' })
    writeFileSync(
      inInstall({ path: 'build.sh' }),
      edit,
    )
    git({
      cwd: folder.install,
      args: [
        'add',
        'build.sh',
      ],
    })
    const [
      , before,
    ] = checkout()
    git({
      cwd: folder.install,
      args: [
        'stash',
        'push',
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
    const incoming = inInstall({ path: 'incoming.txt' })
    writeFileSync(
      incoming,
      'incoming\n',
    )
    writeFileSync(
      inInstall({ path: '.git/othrys-upgrade-from' }),
      JSON.stringify({
        from,
        mergeTarget,
        stashes: [saved],
      }),
    )

    await upgrade({ titan })
    const failed = await settled({
      titan,
      state: 'failed',
    })
    expect(failed.rolledBack).toBe(true)
    expect(folder.head()).toBe(from)
    expect(existsSync(incoming)).toBe(false)
    const [
      , restored,
    ] = checkout()
    expect(restored).toBe(before)
    expect(readFileSync(
      inInstall({ path: 'build.sh' }),
      'utf8',
    )).toBe(edit)
  },
)

test(
  'an upgrade cut after its pull finishes on the commit it pulled, even when origin has moved on',
  async () => {
    const titan = await othrys.titan()
    const from = folder.head()
    const pulled = folder.publish({
      files: { 'build.sh': building({ version: 'pulled' }) },
      message: 'the commit the cut upgrade pulled',
    })
    git({
      cwd: folder.install,
      args: [
        'pull',
        '-q',
      ],
    })
    writeFileSync(
      inInstall({ path: '.git/othrys-upgrade-from' }),
      JSON.stringify({
        from,
        mergeTarget: pulled,
        stashes: [],
      }),
    )
    folder.publish({
      files: { 'build.sh': building({ version: 'newer' }) },
      message: 'published after the cut',
    })

    await upgrade({ titan })
    const finished = await settled({
      titan,
      state: 'restarting',
    })
    expect(finished).toMatchObject({
      from,
      to: pulled,
    })
    expect(folder.head()).toBe(pulled)
    expect(folder.built()).toBe('pulled')
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
  },
)

test(
  'a checkout moved by hand after a cut upgrade is left alone, and the error names the record to delete',
  async () => {
    const titan = await othrys.titan()
    const from = folder.head()
    const mergeTarget = folder.publish({
      files: { 'build.sh': building({ version: 'cut' }) },
      message: 'the commit the cut upgrade pulled',
    })
    folder.publish({
      files: { 'build.sh': building({ version: 'by-hand' }) },
      message: 'pulled by hand',
    })
    git({
      cwd: folder.install,
      args: [
        'pull',
        '-q',
      ],
    })
    const record = inInstall({ path: '.git/othrys-upgrade-from' })
    writeFileSync(
      record,
      JSON.stringify({
        from,
        mergeTarget,
        stashes: [],
      }),
    )
    const before = checkout()

    await upgrade({ titan })
    const leftAlone = await settled({
      titan,
      state: 'failed',
    })
    expect(leftAlone.error).toContain(record)
    expect(checkout()).toEqual(before)

    rmSync(record)
    await upgrade({ titan })
    await settled({
      titan,
      state: 'current',
    })
  },
)

test(
  'a directory replacing a tracked file is preserved when saving local edits would overwrite it',
  async () => {
    const titan = await othrys.titan()
    folder.publish({
      files: { 'upgrade.txt': 'incoming\n' },
      message: 'an unrelated update',
    })
    const replaced = inInstall({ path: 'build.sh' })
    rmSync(replaced)
    const localFile = join(
      replaced,
      'local.txt',
    )
    write({
      path: localFile,
      text: 'local work',
    })
    const before = checkout()

    await upgrade({ titan })
    const failed = await settled({
      titan,
      state: 'failed',
    })
    expect(failed.error).toContain('build.sh')
    expect(checkout()).toEqual(before)
    expect(readFileSync(
      localFile,
      'utf8',
    )).toBe('local work')
  },
)

test(
  'a failed upgrade stays on the new commit rather than go back over an ignored file the previous commit tracks',
  async () => {
    const titan = await othrys.titan()
    rmSync(join(
      folder.authorCheckout,
      'build.sh',
    ))
    const next = folder.publish({
      files: {
        '.gitignore': 'built.txt\ndist/\nbuild.sh\n',
        'install.sh': `echo "exit 1" > build.sh\necho "exit 1" > '${inInstall({ path: 'build.sh' })}'\n`,
      },
      message: 'build.sh becomes a generated file',
    })

    await upgrade({ titan })
    const failed = await settled({
      titan,
      state: 'failed',
    })
    expect(failed).toMatchObject({
      failed: 'build',
      rolledBack: false,
    })
    expect(failed.error).toContain('build.sh')
    expect(folder.head()).toBe(next)
    expect(readFileSync(
      inInstall({ path: 'build.sh' }),
      'utf8',
    )).toBe('exit 1\n')
  },
)

test(
  'a folder that cannot fast-forward is left alone',
  async () => {
    const titan = await othrys.titan()
    folder.publish({
      files: { 'build.sh': building({ version: 'theirs' }) },
      message: 'theirs',
    })
    git({
      cwd: folder.install,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'ours',
      ],
    })
    writeFileSync(
      inInstall({ path: 'build.sh' }),
      'echo local edit\n',
    )
    const before = checkout()

    await upgrade({ titan })
    const failed = await settled({
      titan,
      state: 'failed',
    })
    expect(failed.error).toContain('cannot fast-forward')
    expect(checkout()).toEqual(before)
  },
)

// Flaky in CI: `restarts` can count the restart of the previous test's upgrade, which on 12-22 was still running when this test began.
test.skip(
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

test.each([
  {
    staged: 'exports restartInstall',
    restart: `import { writeFileSync } from 'node:fs'
import { name } from '#upgrade/name.ts'
import word from 'staged-word'
export function restartInstall({ root }) { writeFileSync(process.env.RESTART_MARKER, JSON.stringify({ build: name, word, root })) }`,
    ran: 'staged',
  },
  {
    staged: 'predates restartInstall',
    restart: 'export function restartOthrys() { throw new Error(\'not this one\') }',
    ran: 'active',
  },
  {
    staged: 'has no restart code',
    restart: '',
    ran: 'active',
  },
  {
    staged: 'does not load',
    restart: 'throw new Error(\'broken build\')',
    ran: 'active',
  },
  {
    staged: 'throws a non-error on import',
    restart: 'throw null',
    ran: 'active',
  },
  {
    staged: 'cannot be prepared',
    restart: 'export function restartInstall() { throw new Error(\'not this one\') }',
    ran: 'active',
  },
  {
    staged: 'fails after starting',
    restart: 'export function restartInstall() { throw new Error(\'restart failed\') }',
    ran: 'neither',
  },
])(
  'a restart with a staged build that $staged runs the $ran build\'s restart code',
  async ({
    restart,
    ran,
    staged,
  }) => {
    const install = mkdtempSync(join(
      root,
      'staged-restart-',
    ))
    const marker = join(
      install,
      'restarted.json',
    )
    const active = 'dist.build.0a0a0a0a-0000-4000-8000-000000000001'
    const incoming = 'dist.build.0b0b0b0b-0000-4000-8000-000000000002'

    const write = ({
      path,
      text,
    }: {
      path: string
      text: string
    }) => {
      mkdirSync(
        dirname(join(
          install,
          path,
        )),
        { recursive: true },
      )
      writeFileSync(
        join(
          install,
          path,
        ),
        text,
      )
    }

    write({
      path: 'dist/active-build.json',
      text: JSON.stringify({
        commit: 'a'.repeat(40),
        directory: active,
      }),
    })
    write({
      path: `${active}/package.json`,
      text: JSON.stringify({ type: 'module' }),
    })
    write({
      path: `${active}/upgrade/restart.js`,
      text: `import { writeFileSync } from 'node:fs'
export function restartOthrys() { writeFileSync(process.env.RESTART_MARKER, JSON.stringify({ build: 'active' })) }`,
    })
    write({
      path: '.othrys-upgrade/ready.json',
      text: JSON.stringify({
        commit: 'b'.repeat(40),
        directory: incoming,
      }),
    })
    write({
      path: '.othrys-upgrade/dist/version.json',
      text: '{}',
    })

    if (staged !== 'has no restart code') {
      write({
        path: '.othrys-upgrade/dist/upgrade/restart.js',
        text: restart,
      })
    }

    write({
      path: '.othrys-upgrade/dist/upgrade/name.js',
      text: 'export const name = \'staged\'',
    })
    write({
      path: '.othrys-upgrade/source/node_modules/staged-word/package.json',
      text: JSON.stringify({
        name: 'staged-word',
        type: 'module',
        main: 'index.js',
      }),
    })
    write({
      path: '.othrys-upgrade/source/node_modules/staged-word/index.js',
      text: 'export default \'from the staged source\'',
    })

    if (staged === 'cannot be prepared') {
      mkdirSync(join(
        install,
        '.othrys-upgrade/package.json',
      ))
    }

    vi.stubEnv(
      'RESTART_MARKER',
      marker,
    )
    const serviceLog = join(
      othrysHome(),
      'service.log',
    )
    const logLength = existsSync(serviceLog) ? readFileSync(
      serviceLog,
      'utf8',
    ).length : 0
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    if (ran === 'neither') {
      await expect(requestRestart({ root: install })).rejects.toThrow('The restart process failed')
      expect(existsSync(marker)).toBe(false)
    } else {
      await requestRestart({ root: install })
      expect(JSON.parse(readFileSync(
        marker,
        'utf8',
      ))).toEqual(ran === 'staged' ? {
        build: 'staged',
        word: 'from the staged source',
        root: install,
      } : { build: 'active' })
    }

    if (staged === 'has no restart code') {
      expect(readFileSync(
        serviceLog,
        'utf8',
      ).slice(logLength)).toContain('The upgraded restart is missing')
    }

    expect(activatePendingBuild({ root: install })).toBe(true)
    expect(existsSync(join(
      install,
      '.othrys-upgrade',
    ))).toBe(false)
    expect(readFileSync(
      join(
        install,
        incoming,
        'node_modules/staged-word/index.js',
      ),
      'utf8',
    )).toBe('export default \'from the staged source\'')
  },
)

test(
  'stable upgrades show the latest release and canary upgrades show their merge time',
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
    expect(milestone({
      titan,
      id: canary.id,
    })).toBeUndefined()
    await othrys.restart()
    expect(folder.head()).toBe(four)
    await settled({
      titan,
      state: 'done',
    })
    expect(milestone({
      titan,
      id: canary.id,
    })?.text).toMatch(new RegExp(`^Upgraded to canary-\\d{4}-\\d{2}-\\d{2}-\\d{4}(?:-${four.slice(
      0,
      7,
    )})?$`))

    await follow({ channel: 'stable' })
    expect(await upgradeAvailable({
      root: folder.install,
      channel: 'stable',
    })).toMatchObject({ available: true })
    await until({
      what: 'the stable hint to offer the older stable release',
      check: () => upgradeNotice()?.available === true,
    })
    await upgrade({ titan })
    const returned = await settled({
      titan,
      state: 'restarting',
    })
    expect(returned.to).toBe(three)
    expect(folder.head()).toBe(three)
    expect(folder.built()).toBe('three')
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
    await follow({ channel: 'canary' })
    await upgrade({ titan })
    const backOnCanary = await settled({
      titan,
      state: 'restarting',
    })
    expect(backOnCanary.to).toBe(four)
    await othrys.restart()
    await settled({
      titan,
      state: 'done',
    })
    expect(folder.head()).toBe(four)
    expect(folder.built()).toBe('four')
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

test.each([
  { pullState: 'running' },
  { pullState: 'done' },
])(
  'a backward switch leaves a concurrent checkout commit in place when pull is $pullState',
  async ({ pullState }) => {
    folder.release({
      tag: 'v0.4.0',
      commit: folder.first,
    })
    const canary = folder.publish({
      files: { 'build.sh': building({ version: 'canary' }) },
      message: 'canary',
    })
    expect((await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })).state).toBe('upgraded')
    folder.activate({ commit: canary })
    const concurrent = folder.publish({
      files: { 'build.sh': building({ version: 'concurrent' }) },
      message: 'concurrent',
    })
    git({
      cwd: folder.install,
      args: [
        'fetch',
        'origin',
        'main',
      ],
    })
    let moved = false
    const result = await runUpgrade({
      root: folder.install,
      channel: 'stable',
      progress: ({ steps }) => {
        if (moved || steps[0]?.state !== pullState) {
          return
        }

        expect(folder.head()).toBe(pullState === 'running' ? canary : folder.first)
        git({
          cwd: folder.install,
          args: [
            'reset',
            '--keep',
            concurrent,
          ],
        })
        moved = true
      },
    })
    expect(result.state).toBe('failed')
    expect(result.error).toContain('HEAD changed outside the upgrade')
    expect(folder.head()).toBe(concurrent)
    expect(folder.built()).toBe('canary')
    expect(readFileSync(
      inInstall({ path: 'build.sh' }),
      'utf8',
    )).toBe(building({ version: 'concurrent' }))
  },
)

test(
  'an up-to-date stable upgrade leaves a concurrent checkout commit and the installed build alone',
  async () => {
    folder.release({
      tag: 'v0.4.0',
      commit: folder.first,
    })
    const concurrent = folder.publish({
      files: { 'build.sh': building({ version: 'concurrent' }) },
      message: 'concurrent',
    })
    git({
      cwd: folder.install,
      args: [
        'fetch',
        'origin',
        'main',
      ],
    })
    const result = await runUpgrade({
      root: folder.install,
      channel: 'stable',
      progress: ({ steps }) => {
        if (steps.length !== 1 || steps[0]?.state !== 'done') {
          return
        }

        git({
          cwd: folder.install,
          args: [
            'reset',
            '--keep',
            concurrent,
          ],
        })
      },
    })
    expect(result.state).toBe('failed')
    expect(result.error).toContain('HEAD changed outside the upgrade')
    expect(folder.head()).toBe(concurrent)
    expect(folder.built()).toBe('one')
  },
)

test(
  'a target with a runtime layout this version does not know is built in the checkout, which serves from then on',
  async () => {
    const root = folder.install
    const canary = folder.publish({
      files: { 'build.sh': building({ version: 'canary' }) },
      message: 'canary',
    })
    expect((await runUpgrade({
      root,
      channel: 'canary',
    })).state).toBe('upgraded')
    folder.activate({ commit: canary })
    expect(activeBuildDirectory({ root })).toBeDefined()

    const target = folder.publish({
      files: {
        'build.sh': building({ version: 'next-layout' }),
        'server/upgrade/artifacts.ts': "export const RUNTIME_LAYOUT = 'not-known-here'\n",
      },
      message: 'a new runtime layout',
    })
    expect(await runUpgrade({
      root,
      channel: 'canary',
    })).toMatchObject({
      state: 'upgraded',
      to: target,
    })
    expect(folder.head()).toBe(target)
    expect(folder.built()).toBe('next-layout')
    expect(activeBuildDirectory({ root })).toBeUndefined()
    expect(existsSync(pendingBuild({ root }))).toBe(false)
  },
)

test(
  'a failed backward switch restores the canary checkout, build and saved tracked work',
  async () => {
    const stable = folder.publish({
      files: {
        'build.sh': building({
          version: 'stable',
          fail: true,
        }),
      },
      message: 'stable',
    })
    folder.release({
      tag: 'v0.4.0',
      commit: stable,
    })
    const canary = folder.publish({
      files: {
        'build.sh': building({ version: 'canary' }),
        'notes.txt': 'original',
      },
      message: 'canary',
    })
    expect((await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })).state).toBe('upgraded')
    folder.activate({ commit: canary })
    expect(folder.built()).toBe('canary')
    writeFileSync(
      inInstall({ path: 'notes.txt' }),
      'local edit',
    )
    const result = await runUpgrade({
      root: folder.install,
      channel: 'stable',
    })
    expect(result.state).toBe('failed')
    expect(result.failed).toBe('build')
    expect(result.rolledBack).toBe(true)
    expect(folder.head()).toBe(canary)
    expect(folder.built()).toBe('canary')
    expect(readFileSync(
      inInstall({ path: 'notes.txt' }),
      'utf8',
    )).toBe('local edit')
  },
)

test(
  'a backward switch refuses local-only commits and a target format older than the home',
  async () => {
    folder.release({
      tag: 'v0.4.0',
      commit: folder.first,
    })
    const canary = folder.publish({
      files: { 'build.sh': building({ version: 'canary' }) },
      message: 'canary',
    })
    expect((await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })).state).toBe('upgraded')
    folder.activate({ commit: canary })
    git({
      cwd: folder.install,
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'local-only commit',
      ],
    })
    const local = folder.head()
    const refusedLocal = await runUpgrade({
      root: folder.install,
      channel: 'stable',
    })
    expect(refusedLocal.state).toBe('failed')
    expect(refusedLocal.error).toContain('local commits')
    expect(folder.head()).toBe(local)
    git({
      cwd: folder.install,
      args: [
        'reset',
        '--hard',
        canary,
      ],
    })
    const homeFormat = join(
      othrysHome(),
      'home-format.json',
    )
    const previous = readFileSync(
      homeFormat,
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      homeFormat,
      previous,
    ))
    writeFileSync(
      homeFormat,
      JSON.stringify({ version: 3 }),
    )
    const refusedFormat = await runUpgrade({
      root: folder.install,
      channel: 'stable',
    })
    expect(refusedFormat.state).toBe('failed')
    expect(refusedFormat.error).toBe('This home was upgraded by a newer canary. Wait for the next stable, or ask your Titan to restore the backup taken before the upgrade.')
    expect(folder.head()).toBe(canary)
    expect(folder.built()).toBe('canary')
  },
)

test.each([
  {
    declaration: undefined,
    error: 'does not declare a supported home format',
  },
  {
    declaration: '{"version":0}',
    error: 'must be a positive whole number',
  },
])(
  'a backward switch refuses a release when its home format declaration is $declaration',
  async ({
    declaration,
    error,
  }) => {
    const path = 'server/store/home-format.json'

    if (declaration === undefined) {
      git({
        cwd: folder.authorCheckout,
        args: [
          'rm',
          path,
        ],
      })
    } else {
      writeFileSync(
        join(
          folder.authorCheckout,
          path,
        ),
        declaration,
      )
    }

    const stable = folder.publish({
      files: { 'build.sh': building({ version: 'legacy stable' }) },
      message: 'legacy stable',
    })
    folder.release({
      tag: 'v0.3.0',
      commit: stable,
    })
    mkdirSync(
      dirname(join(
        folder.authorCheckout,
        path,
      )),
      { recursive: true },
    )
    const canary = folder.publish({
      files: {
        'build.sh': building({ version: 'canary' }),
        'server/store/home-format.json': '{"version":2}\n',
      },
      message: 'canary',
    })
    expect((await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })).state).toBe('upgraded')
    folder.activate({ commit: canary })
    const result = await runUpgrade({
      root: folder.install,
      channel: 'stable',
    })
    expect(result.state).toBe('failed')
    expect(result.error).toContain(error)
    expect(folder.head()).toBe(canary)
  },
)

test.each([
  {
    recordType: 'recorded target',
    channel: 'canary' as const,
  },
  {
    recordType: 'legacy record',
    channel: 'stable' as const,
  },
])(
  'an interrupted backward switch with a $recordType rechecks the home format before rebuilding',
  async ({
    recordType,
    channel,
  }) => {
    folder.release({
      tag: 'v0.4.0',
      commit: folder.first,
    })
    const canary = folder.publish({
      files: { 'build.sh': building({ version: 'canary' }) },
      message: 'canary',
    })
    expect((await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })).state).toBe('upgraded')
    folder.activate({ commit: canary })
    git({
      cwd: folder.install,
      args: [
        'reset',
        '--keep',
        folder.first,
      ],
    })
    const record = join(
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
      record,
      recordType === 'legacy record' ? canary : JSON.stringify({
        from: canary,
        mergeTarget: folder.first,
        stashes: [],
      }),
    )
    const homeFormat = join(
      othrysHome(),
      'home-format.json',
    )
    const previous = readFileSync(
      homeFormat,
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      homeFormat,
      previous,
    ))
    writeFileSync(
      homeFormat,
      JSON.stringify({ version: 3 }),
    )
    const result = await runUpgrade({
      root: folder.install,
      channel,
    })
    expect(result.state).toBe('failed')
    expect(result.error).toContain('This home was upgraded by a newer canary.')
    expect(result.rolledBack).toBe(true)
    expect(folder.head()).toBe(canary)
    expect(folder.built()).toBe('canary')
  },
)
