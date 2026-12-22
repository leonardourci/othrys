import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { readEvents } from '#core/event-log.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { editSettings } from './setup/settings-file.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})
afterEach(async () => {
  vi.useRealTimers()
  await app.restart({
    whileStopped: async () => {
      rmSync(
        join(
          process.env.OTHRYS_HOME!,
          'accounts.json',
        ),
        { force: true },
      )
    },
  })
})

async function startWorker({
  titan,
  key,
  harness = 'claude',
}: {
  titan: Awaited<ReturnType<Othrys['titan']>>
  key: string
  harness?: 'claude' | 'codex'
}) {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--harness',
      harness,
      '--key',
      key,
      '--title',
      key,
      '--brief',
      `Brief for ${key}`,
      '--folder',
      folder,
    ],
  })
  const worker = await titan.agent({ cwd: folder })
  await until({
    what: `${key} to take its launch input`,
    check: () => worker.received.length > 0,
  })

  return {
    worker,
    folder,
  }
}

const received = ({
  harness,
  titan,
  folder,
}: {
  harness: 'claude' | 'codex'
  titan?: string
  folder?: string
}) =>
  app[harness].sessions.filter(session => (!titan || session.env.OTHRYS_TITAN === titan)
    && (!folder || session.cwd === folder)).flatMap(session => session.received)

const waits = () => JSON.parse(readFileSync(
  join(
    process.env.OTHRYS_HOME!,
    'accounts.json',
  ),
  'utf8',
))

test(
  'a structured Claude refusal stops only its account and repeated wakes keep one quota notice',
  async () => {
    const titan = await app.titan()
    const { worker: other } = await startWorker({
      titan,
      key: 'other-account',
      harness: 'codex',
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for same-account'),
      hold: true,
    })
    await startWorker({
      titan,
      key: 'same-account',
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for limited'),
      partial: 'Working before the account limit',
      tool: {
        id: 'quota-shell',
        name: 'Bash',
        input: { command: 'synthetic work' },
      },
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    await startWorker({
      titan,
      key: 'limited',
    })
    await until({
      what: 'the account refusal to be saved',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    expect(waits()['claude:test']).toMatchObject({
      until: '2099-01-01T21:00:00.000Z',
      limit: 'week',
    })
    const worker = await titan.agent({ cwd: titan.folder({ name: 'limited' }) })
    await until({
      what: 'the limited session to close',
      check: () => worker.closed,
    })

    for (let repeat = 0; repeat < 5; repeat++) {
      await titan.owner({
        args: [
          'send',
          '--text',
          `Queued while quota is out ${repeat}`,
        ],
      })
    }

    expect(received({
      harness: 'claude',
      titan: titan.id,
    })).toHaveLength(2)
    const full = await titan.owner({
      args: [
        'task',
        'show',
        'limited',
        '--full',
      ],
    })
    expect(full.task.interruptedWork.jobs).toContain('Bash')
    const reports = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .flatMap(event => event.type === 'titan.message' && event.data.quotaAccount ? [event.data] : [])
    expect(reports).toHaveLength(1)
    expect(reports[0].text).toContain('(limited)')
    expect(reports[0].text).toContain('(same-account)')
    const notices = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .filter(event => event.type === 'titan.message' && event.data.text.startsWith('Claude is out') && !event.data.quotaAccount)
    expect(notices).toHaveLength(1)
    expect(other.closed).toBe(false)
    await app.restart({ restored: { id: titan.id } })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'limited',
      ],
    })).code).toBe('OUT_OF_QUOTA')
  },
)

test(
  'a reset passing while the server is off resumes quota work while an owner pause still wins',
  async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-12-22T10:00:00Z')
    const titan = await app.titan()
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for unpaused-reset'),
      hold: true,
    })
    await startWorker({
      titan,
      key: 'unpaused-reset',
    })
    const unpaused = titan.folder({ name: 'unpaused-reset' })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for reset-work'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-22T11:00:00Z') / 1000,
      },
    })
    await startWorker({
      titan,
      key: 'reset-work',
    })
    const folder = titan.folder({ name: 'reset-work' })
    await until({
      what: 'quota work to stop',
      check: () => app.claude.sessions.find(session => session.cwd === folder)?.closed,
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'reset-work',
      ],
    })
    await app.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        vi.setSystemTime('2026-12-22T12:00:00Z')
      },
    })
    await until({
      what: 'unpaused work to resume automatically after the offline reset',
      check: () => received({
        harness: 'claude',
        folder: unpaused,
      }).length === 2,
    })
    expect(received({
      harness: 'claude',
      folder,
    })).toHaveLength(1)
    await titan.owner({
      args: [
        'resume',
        '--task',
        'reset-work',
      ],
    })
    await until({
      what: 'one resumed worker after the reset',
      check: () => received({
        harness: 'claude',
        folder,
      }).length === 2,
    })
    expect((await titan.task({ key: 'reset-work' })).pause).toBeUndefined()
  },
)

test(
  'Codex structured quota errors without a reset wait until an owner asks for one attempt',
  async () => {
    const titan = await app.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          account: 'codex:test',
        }),
      ],
    })
    page.close()
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Hit a structured limit'),
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Hit a structured limit',
      ],
    })
    await until({
      what: 'unknown-reset Codex quota to be saved',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['codex:test'],
    })
    expect(waits()['codex:test'].until).toBeUndefined()
    await app.restart({ restored: { id: titan.id } })
    const before = received({
      harness: 'codex',
      titan: titan.id,
    }).length
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Try once more'),
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Try once more',
      ],
    })
    await until({
      what: 'one explicit quota probe to finish',
      check: () => received({
        harness: 'codex',
        titan: titan.id,
      }).length === before + 1
        && app.home().scopes[titan.id]?.state.accountProbes?.['codex:test'] === undefined,
    })
    expect(received({
      harness: 'codex',
      titan: titan.id,
    })).toHaveLength(before + 1)
    expect(waits()['codex:test'].until).toBeUndefined()
    const notices = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).filter(event => event.type === 'titan.message' && event.data.text.startsWith('Your message is queued.'))
    expect(notices).toHaveLength(0)
  },
)

test(
  'a fresh existing usage reading clears a wait before its reset',
  async () => {
    const titan = await app.titan()
    const { worker: session } = await startWorker({
      titan,
      key: 'bought-usage',
    })
    await until({
      what: 'the initial worker turn to finish',
      check: () => session.answered === 1,
    })
    const held = join(
      session.env.CLAUDE_CONFIG_DIR!,
      'hold',
    )
    const reached = join(
      session.env.CLAUDE_CONFIG_DIR!,
      'held',
    )
    const claudeWindows = join(
      session.env.CLAUDE_CONFIG_DIR!,
      'windows',
    )
    writeFileSync(
      held,
      '',
    )
    writeFileSync(
      claudeWindows,
      JSON.stringify([
        {
          label: 'week',
          percentRemaining: 80,
          resetsAt: '2099-01-01T00:00:00Z',
        },
      ]),
    )
    onTestFinished(() => {
      rmSync(
        held,
        { force: true },
      ); rmSync(
        reached,
        { force: true },
      ); rmSync(
        claudeWindows,
        { force: true },
      )
    })
    const stale = titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        'bought-usage',
        '--force',
      ],
    })
    await until({
      what: 'the existing quota reading to be held before the refusal',
      check: () => existsSync(reached),
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Use up quota while a reading is held'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T00:00:00Z') / 1000,
      },
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'bought-usage',
        '--harness',
        'claude',
        '--text',
        'Use up quota while a reading is held',
      ],
    })
    await until({
      what: 'the newer refusal to stop its account',
      check: () => session.closed && app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    rmSync(
      held,
      { force: true },
    )
    await stale
    expect(waits()['claude:test']).toBeDefined()
    writeFileSync(
      claudeWindows,
      JSON.stringify([
        {
          label: 'session',
          percentRemaining: 80,
          resetsAt: '2099-01-01T00:00:00Z',
        },
        {
          label: 'week',
          percentRemaining: 0,
          resetsAt: '2099-01-01T00:00:00Z',
        },
      ]),
    )
    await titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        'bought-usage',
        '--force',
      ],
    })
    expect(waits()['claude:test']).toBeDefined()
    const marker = join(
      session.env.CLAUDE_CONFIG_DIR!,
      'percent',
    )
    writeFileSync(
      marker,
      '80',
    )
    onTestFinished(() => rmSync(
      marker,
      { force: true },
    ))
    await titan.owner({
      args: [
        'rule',
        'now',
      ],
    })
    await until({
      what: 'the fresh reading to clear the quota wait',
      check: () =>
        !app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    await until({
      what: 'the worker to resume before its original reset',
      check: () =>
        received({
          harness: 'claude',
          folder: session.cwd,
        }).length === 3,
    })
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for bought-codex'),
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    const { worker: codex } = await startWorker({
      titan,
      key: 'bought-codex',
      harness: 'codex',
    })
    await until({
      what: 'the Codex account to wait',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['codex:test'],
    })
    const windows = join(
      codex.env.CODEX_HOME!,
      'windows',
    )
    writeFileSync(
      windows,
      JSON.stringify([
        {
          label: 'session',
          percentRemaining: 80,
          resetsAt: '2099-01-01T21:00:00Z',
        },
        {
          label: 'week',
          percentRemaining: 80,
          resetsAt: '2099-01-07T21:00:00Z',
        },
      ]),
    )
    onTestFinished(() => rmSync(
      windows,
      { force: true },
    ))
    await titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        'bought-codex',
        '--force',
      ],
    })
    await until({
      what: 'fresh positive Codex windows to clear an unknown account limit',
      check: () => !app.home().scopes[titan.id]?.state.accountWaits?.['codex:test']
        && received({
          harness: 'codex',
          folder: codex.cwd,
        }).length === 2,
    })
  },
)

test(
  'quota words and allowed overage do not pause an account with an arbitrary configured name',
  async () => {
    editSettings({
      change: ({ document }) => {
        document.accounts['constructor'] = document.accounts['claude:test']
      },
    })
    const titan = await app.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          account: 'constructor',
        }),
      ],
    })
    page.close()
    app.claude.plan({
      titan: titan.id,
      text: 'Report quota wording',
      reply: "You've hit your weekly limit",
    })
    const session = await titan.chat({ text: 'Report quota wording' })
    await until({
      what: 'the ordinary reply to finish',
      check: () => session.answered === 1,
    })
    app.claude.plan({
      titan: titan.id,
      text: 'Continue with allowed overage',
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        overageStatus: 'allowed',
      },
    })
    await titan.chat({ text: 'Continue with allowed overage' })
    await until({
      what: 'allowed overage to finish normally',
      check: () => session.answered === 2,
    })
    expect(Object.hasOwn(
      app.home().scopes[titan.id]?.state.accountWaits ?? {},
      'constructor',
    )).toBe(false)
  },
)

test(
  'low quota warns once per window over restart, and its setting never changes worker dispatch',
  async () => {
    const titan = await app.titan()
    const warningCount = () => readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .filter(event => event.type === 'titan.message' && event.id.startsWith('quota-warning:')).length
    app.claude.plan({
      titan: titan.id,
      text: 'Read the first usage window',
      quota: {
        status: 'allowed_warning',
        utilization: 0.9,
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    const first = await titan.chat({ text: 'Read the first usage window' })
    await until({
      what: 'the threshold warning to be saved',
      check: () => warningCount() === 1,
    })
    await until({
      what: 'the usage turn to finish',
      check: () => first.answered === 1,
    })
    await app.restart({ restored: { id: titan.id } })
    app.claude.plan({
      titan: titan.id,
      text: 'Read that same window again',
      quota: {
        status: 'allowed_warning',
        utilization: 0.95,
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    const next = await titan.chat({ text: 'Read that same window again' })
    await until({
      what: 'the second usage turn to finish',
      check: () => next.answered === 1,
    })
    expect(warningCount()).toBe(1)
    const page = await titan.page()
    await page.send({
      name: 'settings',
      args: [
        'set',
        '--json',
        JSON.stringify({ quotaWarningPercent: 0 }),
      ],
    })
    page.close()
    app.claude.plan({
      titan: titan.id,
      text: 'Read a new disabled window',
      quota: {
        status: 'allowed_warning',
        utilization: 0.99,
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-02-01T21:00:00Z') / 1000,
      },
    })
    const disabled = await titan.chat({ text: 'Read a new disabled window' })
    await until({
      what: 'the disabled warning turn to finish',
      check: () => disabled.answered === 2,
    })
    expect(warningCount()).toBe(1)
    const worker = await startWorker({
      titan,
      key: 'warning-keeps-dispatch',
    })
    expect(worker.worker.provider).toBe('claude')
  },
)

test(
  'the existing Titan agent picker releases waiting messages on another account immediately',
  async () => {
    const titan = await app.titan()
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Trigger quota before switching'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Trigger quota before switching',
      ],
    })
    await until({
      what: 'Titan quota to stop its account',
      check: () =>
        app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Remember this while waiting',
      ],
    })
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          account: 'codex:test',
        }),
      ],
    })
    page.close()
    await until({
      what: 'the new account to take the waiting message',
      check: () =>
        received({
          harness: 'codex',
          titan: titan.id,
        }).some(text => text.includes('Remember this while waiting')),
    })
    expect(received({
      harness: 'codex',
      titan: titan.id,
    })
      .filter(text => text.includes('Remember this while waiting'))).toHaveLength(1)
    expect(waits()['claude:test']).toBeDefined()
  },
)

test(
  'a refused limit whose reset is already past waits without a retry loop',
  async () => {
    const titan = await app.titan()
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Report a past reset'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2000-01-01T00:00:00Z') / 1000,
      },
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Report a past reset',
      ],
    })
    await until({
      what: 'the stale reset to become an unknown-reset wait',
      check: () =>
        app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    expect(waits()['claude:test'].until).toBeUndefined()
    await app.restart({ restored: { id: titan.id } })
    expect(received({
      harness: 'claude',
      titan: titan.id,
    })).toHaveLength(1)
  },
)
