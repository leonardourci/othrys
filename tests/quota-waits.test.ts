import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { readEvents } from '#core/event-log.ts'
import { nativeHome } from '#core/native-home.ts'
import { loadTitan } from '#core/store.ts'
import { useFakeClock } from './setup/clock.ts'
import { legacyQuotaMarks } from './setup/legacy.ts'
import { appendOldMessages, markEveryOldMessage } from './setup/old-home.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { forgetQuota } from './setup/quota.ts'
import { editSettings } from './setup/settings-file.ts'
import { workerLine } from './setup/worker-log.ts'
import { observedStatus } from '#web-tasks/observed-status.ts'

const FIRST_ACCOUNTS = [
  'claude:test',
  'codex:test',
]

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await app.restart({
    whileStopped: async () => {
      rmSync(
        join(
          process.env.OTHRYS_HOME!,
          'accounts.json',
        ),
        { force: true },
      )
      await forgetQuota()
      editSettings({
        change: ({ document }) => {
          document.global.quotaWarningPercent = 10
          document.accounts = Object.fromEntries(Object.entries(document.accounts)
            .filter(([name]) => FIRST_ACCOUNTS.includes(name)))
        },
      })
    },
  })
})

async function startWorker({
  titan,
  key,
  harness = 'claude',
  account,
  project,
  model,
}: {
  titan: Awaited<ReturnType<Othrys['titan']>>
  key: string
  harness?: 'claude' | 'codex'
  account?: string
  project?: string
  model?: string
}) {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      key,
      '--title',
      key,
      '--brief',
      `Brief for ${key}`,
      '--folder',
      folder,
      ...project ? [
        '--project',
        project,
      ] : [],
    ],
  })
  await titan.owner({
    args: [
      'task',
      'start',
      key,
      '--harness',
      harness,
      '--folder',
      folder,
      ...model ? [
        '--model',
        model,
      ] : [],
      ...account ? [
        '--account',
        account,
      ] : [],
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

const quotaNotice = ({ titanId }: { titanId: string }) => readEvents({
  titanId,
  types: ['titan.message'],
}).flatMap(event => event.type === 'titan.message' && event.data.quotaAccount ? [event.data.text] : [])
  .at(-1)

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
    vi.stubEnv(
      'TZ',
      'UTC',
    )
    const titan = await app.titan()
    const { worker: other } = await startWorker({
      titan,
      key: 'other-account',
      harness: 'codex',
    })
    const secondLogin = titan.folder({ name: 'second-login' })
    editSettings({
      change: ({ document }) => {
        document.accounts['another-claude'] = {
          provider: 'claude',
          folder: secondLogin,
        }
      },
    })
    const { worker: sameProvider } = await startWorker({
      titan,
      key: 'another-login',
      account: 'another-claude',
    })
    const { worker: completed } = await startWorker({
      titan,
      key: 'finished-before-limit',
    })
    await until({
      what: 'the completed worker to finish its turn',
      check: () => completed.answered === 1,
    })
    await titan.owner({
      args: [
        'outcome',
        'finished-before-limit',
        'done',
      ],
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
    })).toHaveLength(4)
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
    expect(reports[0].text).toContain('claude:test has 0% left of its week (resets 2099-01-01T21:00Z)')
    expect(reports[0].text).not.toContain('(finished-before-limit)')
    expect(reports[0].text).not.toContain('(another-login)')
    const notices = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .filter(event => event.type === 'titan.message' && event.data.text.startsWith('claude:test has 0% left') && !event.data.quotaAccount)
    expect(notices).toHaveLength(1)
    expect(other.closed).toBe(false)
    expect(sameProvider.closed).toBe(false)
    await titan.owner({
      args: [
        'task',
        'send',
        'another-login',
        '--harness',
        'claude',
        '--text',
        'Continue on the other Claude login',
      ],
    })
    await until({
      what: 'the other login on the same provider to accept more work',
      check: () => sameProvider.received.some(text => text.includes('Continue on the other Claude login')),
    })
    expect(waits()['another-claude']).toBeUndefined()
    await app.restart({ restored: { id: titan.id } })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'limited',
        '--account',
        'claude:test',
      ],
    })).code).toBe('OUT_OF_QUOTA')
    expect(loadTitan({ titanId: titan.id }).state.contextNotes?.filter(note => note.quotaAccount === 'claude:test')).toHaveLength(1)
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
      what: 'the retained account report to reach Titan after switching accounts',
      check: () => received({
        harness: 'codex',
        titan: titan.id,
      }).some(text =>
        text.includes('Waiting cards:') && text.includes('(limited)') && text.includes('(same-account)') && text.includes('21:00')),
    })
    expect(received({
      harness: 'codex',
      titan: titan.id,
    }).filter(text => text.includes('Waiting cards:'))).toHaveLength(1)
  },
)

test(
  'a refused Opus week leaves Sonnet working on the same account and allows a model switch',
  async () => {
    const titan = await app.titan()
    const page = await titan.page()
    onTestFinished(() => page.close())
    await page.send({
      name:'titan-agent',
      args:[
        JSON.stringify({
          harness:'claude',
          account:'claude:test',
          model:'claude-opus-5-5',
        }),
      ],
    })
    const main = await titan.chat({text:'Watch the model-specific work'})
    await until({
      what:'the opening turn to finish',
      check:()=> main.answered===1,
    })
    const sonnetPlan = app.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Brief for sonnet-active'),
      hold:true,
      partial:'Sonnet is working.',
    })
    onTestFinished(()=>sonnetPlan.release())
    const {worker:sonnet} = await startWorker({
      titan,
      key:'sonnet-active',
      model:'claude-sonnet-5-5',
    })
    app.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Brief for opus-limited'),
      hold:true,
      quota:{
        status:'rejected',
        rateLimitType:'seven_day_opus',
        resetsAt:Date.parse('2099-01-01T21:00:00Z')/1000,
      },
    })
    const {worker:opus} = await startWorker({
      titan,
      key:'opus-limited',
      model:'claude-opus-5-5',
    })
    await until({
      what:'the refused Opus worker to stop',
      check:()=>opus.closed && waits()['claude:test']?.limit==='Opus week',
    })
    expect(sonnet.closed).toBe(false)
    await titan.owner({
      args:[
        'send',
        '--text',
        'Continue after the model switch',
      ],
    })
    await page.send({
      name:'titan-agent',
      args:[
        JSON.stringify({
          harness:'claude',
          account:'claude:test',
          model:'claude-sonnet-5-5',
        }),
      ],
    })
    await until({
      what:'the waiting Titan message to run on Sonnet',
      check:()=>received({
        harness:'claude',
        titan:titan.id,
      }).some(text=>text.includes('Continue after the model switch')),
    })
    sonnetPlan.release()
    await until({
      what:'Sonnet to finish its unaffected turn',
      check:()=>sonnet.answered===1,
    })
    const {worker:haiku} = await startWorker({
      titan,
      key:'haiku-after-limit',
      model:'haiku',
    })
    await until({
      what:'a new unaffected model to finish',
      check:()=>haiku.answered===1,
    })
    expect(waits()['claude:test'].limit).toBe('Opus week')
    await until({
      what: 'the notice to name the Opus week',
      check: () => quotaNotice({ titanId: titan.id })?.startsWith('claude:test has 0% left of its Opus week (resets '),
    })
    app.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Reach the separate Sonnet limit'),
      hold:true,
      quota:{
        status:'rejected',
        rateLimitType:'seven_day_sonnet',
        resetsAt:Date.parse('2099-01-02T21:00:00Z')/1000,
      },
    })
    await titan.owner({
      args:[
        'task',
        'send',
        'sonnet-active',
        '--harness',
        'claude',
        '--text',
        'Reach the separate Sonnet limit',
      ],
    })
    await until({
      what:'the separate Sonnet refusal',
      check:()=>sonnet.closed && waits()['claude:test']?.limit==='Sonnet week',
    })
    expect(haiku.closed).toBe(false)
    await app.restart({restored:{id:titan.id}})
    expect((await titan.ownerRefused({
      args:[
        'task',
        'start',
        'opus-limited',
      ],
    })).code).toBe('OUT_OF_QUOTA')
    expect(waits()['claude:test']).toMatchObject({
      limit:'Sonnet week',
      additionalLimits:[
        {
          limit:'Opus week',
          until:'2099-01-01T21:00:00.000Z',
        },
      ],
    })
    expect((await titan.ownerRefused({
      args:[
        'task',
        'start',
        'sonnet-active',
      ],
    })).code).toBe('OUT_OF_QUOTA')
    const {worker:recoveredHaiku}=await startWorker({
      titan,
      key:'haiku-after-restart',
      model:'haiku',
    })
    await until({
      what:'the unaffected model to run after restart',
      check:()=>recoveredHaiku.answered===1,
    })
  },
)

test(
  'quota messages keep their order across a reset, an owner pause and a restart before delivery',
  async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-12-22T10:00:00Z')
    const titan = await app.titan()
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: 'quota-recovery' }),
      ],
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for ordered-recovery'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-22T11:00:00Z') / 1000,
      },
    })
    const { folder } = await startWorker({
      titan,
      key: 'ordered-recovery',
      project: 'quota-recovery',
    })
    await until({
      what: 'the quota wait before owner messages',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })

    await titan.owner({
      args: [
        'send',
        '--text',
        '/synthetic-quota-command',
      ],
    })

    for (const suffix of [
      'first',
      'second',
      'third',
    ]) {
      await titan.owner({
        args: [
          'task',
          'send',
          'ordered-recovery',
          '--harness',
          'claude',
          '--text',
          `ordered-card-${suffix}`,
        ],
      })
      await titan.owner({
        args: [
          'send',
          '--text',
          `ordered-titan-${suffix}`,
        ],
      })
    }

    await titan.owner({ args: ['pause'] })
    await titan.owner({
      args: [
        'pause',
        '--project',
        'quota-recovery',
      ],
    })
    await app.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        vi.setSystemTime('2026-12-22T12:00:00Z')
      },
    })
    await until({
      what: 'the offline reset to pass while owner pauses prevent delivery',
      check: () => !waits()['claude:test'],
    })
    const cardInputs = () => received({
      harness: 'claude',
      folder,
    }).flatMap(text => text.match(/ordered-card-(first|second|third)/g) ?? [])
    const titanInputs = () => received({
      harness: 'claude',
      titan: titan.id,
    }).flatMap(text => text.match(/ordered-titan-(first|second|third)/g) ?? [])
    expect(cardInputs()).toEqual([])
    expect(titanInputs()).toEqual([])
    const resumeSummary = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Work resumed. Restarted workers: none.'),
      hold: true,
    })
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the resume summary before taking the waiting owner inputs',
      check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR === 'titan'
        && session.received.some(text => text.includes('Work resumed. Restarted workers: none.'))),
    })
    expect(titanInputs()).toEqual([])
    expect((loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
      .filter(message => message.text.startsWith('ordered-titan-') && !message.received)).toHaveLength(3)
    const resumedBatch = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('ordered-titan-first'),
      hold: true,
    })
    resumeSummary.release()
    await until({
      what: 'the confirmed resume summary to clear the interruption and deliver every waiting input in one batch',
      check: () => !loadTitan({ titanId: titan.id }).state.cards.$titan?.interruptedWork
        && titanInputs().length === 3,
    })
    expect(titanInputs()).toEqual([
      'ordered-titan-first',
      'ordered-titan-second',
      'ordered-titan-third',
    ])
    const receiving = app.claude.sessions.findLast(session => session.env.OTHRYS_TITAN === titan.id
      && session.received.some(text => text.includes('ordered-titan-first')))!
    expect(receiving.received.at(-1)).toContain('ordered-titan-second')
    expect(receiving.received.at(-1)).toContain('ordered-titan-third')
    expect(receiving.answered).toBeLessThan(receiving.received.length)
    const command = received({
      harness: 'claude',
      titan: titan.id,
    }).find(text => text.includes('/synthetic-quota-command'))
    expect(command).toBeDefined()
    expect(command).not.toContain('ordered-titan-first')
    resumedBatch.release()
    expect(cardInputs()).toEqual([])
    await titan.owner({
      args: [
        'resume',
        '--project',
        'quota-recovery',
      ],
    })
    await until({
      what: 'all waiting card inputs after its project is resumed',
      check: () => cardInputs().length === 3,
    })
    expect(cardInputs()).toEqual([
      'ordered-card-first',
      'ordered-card-second',
      'ordered-card-third',
    ])
    await until({
      what: 'durable receipts for every waiting Titan input',
      check: () => (loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
        .filter(message => message.text.startsWith('ordered-titan-') && message.received).length === 3,
    })
    await until({
      what: 'all recovered turns to finish before restarting completed work',
      check: () => app.claude.sessions
        .filter(session => session.env.OTHRYS_TITAN === titan.id && !session.closed)
        .every(session => session.answered === session.received.length),
    })
    await app.restart({ restored: { id: titan.id } })
    expect(titanInputs()).toEqual([
      'ordered-titan-first',
      'ordered-titan-second',
      'ordered-titan-third',
    ])
    expect(cardInputs()).toEqual([
      'ordered-card-first',
      'ordered-card-second',
      'ordered-card-third',
    ])
    expect((loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
      .filter(message => message.text.startsWith('ordered-titan-') && message.received && !message.quotaWaiting)).toHaveLength(3)
  },
)

test(
  'quota messages handed to Titan but cut by a restart before it takes them come back once, in the restart notice',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-22T10:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for handover-limit'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-22T11:00:00Z') / 1000,
      },
    })
    await startWorker({
      titan,
      key: 'handover-limit',
    })
    await until({
      what: 'the usage limit before the owner messages',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    const texts = [
      'handover-first',
      '/synthetic-handover-command',
      'handover-second',
    ]

    for (const text of texts) {
      await titan.owner({
        args: [
          'send',
          '--text',
          text,
        ],
      })
    }

    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('handover-first'),
      hold: true,
    })
    await titan.owner({ args: ['pause'] })
    await app.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        clock.set({ at: '2026-12-22T12:00:00Z' })
      },
    })
    await until({
      what: 'the offline reset to pass',
      check: () => !waits()['claude:test'],
    })
    await titan.owner({ args: ['resume'] })
    const titanReceived = () => received({
      harness: 'claude',
      titan: titan.id,
    })
    await until({
      what: 'the later messages handed to Titan behind its held turn',
      check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.arrivedPrompts?.some(text => text.endsWith('handover-second'))),
    })
    expect(titanReceived().filter(text => text.includes('handover-second'))).toEqual([])

    await app.restart({ restored: { id: titan.id } })
    const notice = await until({
      what: 'the restart notice for the cut turn',
      check: () => titanReceived().find(text => text.includes('restart cut your last turn')),
    })
    const second = loadTitan({ titanId: titan.id }).state.titanMessages?.find(message => message.text === 'handover-second')
    expect(notice).toContain(`Read owner message ${JSON.stringify(second?.id)}`)

    await titan.owner({
      args: [
        'send',
        '--text',
        'handover-after-restart',
      ],
    })
    await until({
      what: 'Titan to answer a later message after the restart',
      check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(text => text.endsWith('handover-after-restart'))
        && session.answered === session.received.length),
    })
    expect(titanReceived().flatMap(text => texts.filter(sent => text.includes(sent)))).toEqual(['handover-first'])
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
    expect((await titan.task({ key: 'reset-work' })).pause).toBeDefined()
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'reset-work',
      ],
    })).code).toBe('PAUSED')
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
    await titan.owner({
      args: [
        'pause',
        '--task',
        'reset-work',
      ],
    })
    vi.setSystemTime('2026-12-22T12:00:00Z')
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Reach the next online reset'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-22T12:00:01Z') / 1000,
      },
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'unpaused-reset',
        '--harness',
        'claude',
        '--text',
        'Reach the next online reset',
      ],
    })
    await until({
      what: 'the online quota wait to be recorded',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'unpaused-reset',
        '--harness',
        'claude',
        '--text',
        'Keep this card message until the online reset',
        '--event-id',
        'online-card-message',
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Keep this Titan message until the online reset',
      ],
    })
    vi.setSystemTime('2026-12-22T12:01:00Z')
    await until({
      what: 'the live reset timer to release the card message once',
      check: () => received({
        harness: 'claude',
        folder: unpaused,
      }).filter(text => text.includes('Keep this card message until the online reset')).length === 1,
    })
    await until({
      what: 'the live reset timer to release the Titan message once',
      check: () => received({
        harness: 'claude',
        titan: titan.id,
      }).filter(text => text.includes('Keep this Titan message until the online reset')).length === 1,
    })
    expect(waits()['claude:test']).toBeUndefined()
    expect(received({
      harness: 'claude',
      folder,
    })).toHaveLength(2)
    expect((await titan.task({ key: 'reset-work' })).pause).toBeDefined()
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
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name: 'Probe' }),
      ],
    })
    const { worker: independentlyPaused } = await startWorker({
      titan,
      key: 'paused-probe',
      harness: 'codex',
      project: 'Probe',
    })
    const { worker: openWorker } = await startWorker({
      titan,
      key: 'open-probe',
      harness: 'codex',
      project: 'Probe',
    })
    await until({
      what: 'both initial Codex worker turns to settle',
      check: () => independentlyPaused.answered === 2 && openWorker.answered === 2,
    })
    const activeProbeWorker = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the probe worker active'),
      hold: true,
    })
    onTestFinished(() => activeProbeWorker.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'open-probe',
        '--harness',
        'codex',
        '--text',
        'Keep the probe worker active',
      ],
    })
    await until({
      what: 'the probe worker to run before quota stops it',
      check: () => openWorker.received.some(text => text.includes('Keep the probe worker active')),
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'paused-probe',
      ],
    })
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Hit a structured limit'),
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    const firstInput = await titan.owner({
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
    await until({
      what: 'the unpaused worker to stop on quota',
      check: () => openWorker.closed,
    })
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Resumed after a pause'),
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    const openTask = await titan.task({ key: 'open-probe' })
    await titan.owner({
      args: [
        'resume',
        '--project',
        openTask.project,
      ],
    })
    await until({
      what: 'Resume to offer the retry to runnable work instead of an independently paused card',
      check: () => received({
        harness: 'codex',
        folder: openWorker.cwd,
      }).filter(text => text.includes('Resumed after a pause')).length === 1
        && app.home().scopes[titan.id]?.state.accountProbes?.['codex:test'] === undefined,
    })
    expect(independentlyPaused.received).toHaveLength(2)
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
    const retryInput = await titan.owner({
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
    expect(readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .filter(event => event.type === 'titan.message' && event.data.text.startsWith('codex:test has 0% left of its quota') && !event.data.quotaAccount)).toHaveLength(1)
    const credited = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Quota is available on this attempt'),
      hold: true,
      rateLimits: {
        rateLimitReachedType: null,
        credits: { hasCredits: true },
      },
    })
    onTestFinished(() => credited.release())
    await titan.owner({
      args: [
        'send',
        '--text',
        'Quota is available on this attempt',
      ],
    })
    await until({
      what: 'available credits in a structured Codex reading to clear the wait during the probe',
      check: () => !app.home().scopes[titan.id]?.state.accountWaits?.['codex:test'],
    })
    credited.release()
    await until({
      what: 'a successful owner probe to release all earlier waiting messages',
      check: () => {
        const state = app.home().scopes[titan.id]?.state
        const messages = loadTitan({ titanId: titan.id }).state.titanMessages ?? []
        const first = messages.find(message => message.id === firstInput.message)
        const retry = messages.find(message => message.id === retryInput.message)

        return !state?.accountWaits?.['codex:test'] && first?.received && retry?.received
      },
    })
    const heldCard = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for mid-queue'),
      hold: true,
    })
    onTestFinished(() => heldCard.release())
    const { worker: midWorker } = await startWorker({
      titan,
      key: 'mid-queue',
      harness: 'codex',
    })
    const midTask = await titan.task({ key: 'mid-queue' })
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep the card request during a limit'),
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'mid-queue',
        '--harness',
        'codex',
        '--text',
        'Keep the card request during a limit',
        '--event-id',
        'quota-card-first',
      ],
    })
    await until({
      what: 'the refused card input to wait for another owner attempt and its worker to stop',
      check: () => {
        const state = loadTitan({ titanId: titan.id }).state
        const first = state.cards[midTask.id]?.replies?.find(reply => reply.id === 'quota-card-first')

        return midWorker.closed && state.accountWaits?.['codex:test'] && first?.state === 'queued' && !first.worker?.session
      },
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'mid-queue',
        '--harness',
        'codex',
        '--text',
        'Continue with this second card instruction',
        '--event-id',
        'quota-card-second',
      ],
    })
    await until({
      what: 'one card retry to release both queued owner instructions',
      check: () => {
        const replies = loadTitan({ titanId: titan.id }).state.cards[midTask.id]?.replies

        return replies?.find(reply => reply.id === 'quota-card-first')?.state === 'delivered'
          && replies.find(reply => reply.id === 'quota-card-second')?.state === 'delivered'
      },
    })
    expect(received({
      harness: 'codex',
      folder: midWorker.cwd,
    }).filter(text => text.includes('Keep the card request during a limit'))).toHaveLength(2)
    expect(received({
      harness: 'codex',
      folder: midWorker.cwd,
    }).filter(text => text.includes('Continue with this second card instruction'))).toHaveLength(1)
    expect(received({
      harness: 'codex',
      folder: independentlyPaused.cwd,
    })).toHaveLength(2)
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
        'usage',
        '--refresh',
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
    await until({
      what: 'the recovered account report to leave the retained context',
      check: () => !loadTitan({ titanId: titan.id }).state.contextNotes?.some(note => note.quotaAccount === 'claude:test'),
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
        && app.codex.sessions.some(session => session.cwd === codex.cwd
          && session.answered === session.received.length
          && session.received.some(text => text.includes('Read the current task state and continue the work that was stopped.'))),
    })
  },
)

test(
  'a refused brief resumes when a fresh reading clears its wait before the refusal is written',
  async () => {
    const titan = await app.titan()
    const refusal = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for cleared-early'),
      hold: true,
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
    const { worker: codex } = await startWorker({
      titan,
      key: 'cleared-early',
      harness: 'codex',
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
      ]),
    )
    onTestFinished(() => rmSync(
      windows,
      { force: true },
    ))
    const writes = Promise.withResolvers<void>()
    onTestFinished(() => writes.resolve())
    const codexWait = () => loadTitan({ titanId: titan.id }).state.accountWaits?.['codex:test']
    let writerHeld = false
    const held = nativeHome().run({
      fn: () => {
        writerHeld = true

        return writes.promise
      },
    })
    await until({
      what: 'the writer to be held',
      check: () => writerHeld,
    })
    refusal.release()
    await until({
      what: 'the refusal to stop the Codex account',
      check: codexWait,
    })
    const refresh = titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        'cleared-early',
        '--force',
      ],
    })
    await until({
      what: 'the fresh reading to clear the wait before the refusal is written',
      check: () => !codexWait(),
    })
    writes.resolve()
    await held
    await refresh
    await until({
      what: 'the worker to be told to continue the refused work',
      check: () => received({
        harness: 'codex',
        folder: codex.cwd,
      }).some(text => text.includes('continue the work that was stopped')),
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
      match: ({ text }) => text.includes('Continue with allowed overage'),
      quota: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        overageStatus: 'allowed',
      },
    })
    const overage = await titan.owner({
      args: [
        'send',
        '--text',
        'Continue with allowed overage',
      ],
    })
    await until({
      what: 'allowed overage to finish normally',
      check: () => {
        const messages = loadTitan({ titanId: titan.id }).state.titanMessages

        return messages?.find(message => message.id === overage.message)?.received
      },
    })
    expect(session.closed).toBe(false)
    expect(Object.hasOwn(
      app.home().scopes[titan.id]?.state.accountWaits ?? {},
      'constructor',
    )).toBe(false)
    expect(readEvents({
      titanId: titan.id,
      types: ['task.pause-interrupted'],
    })).toHaveLength(0)
  },
)

test(
  'low quota warns once per window over restart, and its setting never changes worker dispatch',
  async () => {
    vi.stubEnv(
      'TZ',
      'UTC',
    )
    const titan = await app.titan()
    const warnings = () => readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .flatMap(event => event.type === 'titan.message' && event.data.text.includes('% left of its ')
        ? [event.data.text] : [])
    const warningCount = () => warnings().length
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
    expect(warnings()).toEqual(['claude:test has 10% left of its week (resets 2099-01-01T21:00Z) · Titan uses it'])
    app.claude.plan({
      titan: titan.id,
      text: 'Read the next enabled window',
      quota: {
        status: 'allowed_warning',
        utilization: 0.95,
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-02-01T21:00:00Z') / 1000,
      },
    })
    await titan.chat({ text: 'Read the next enabled window' })
    await until({
      what: 'the new limit window to get its own warning',
      check: () => warningCount() === 2,
    })
    editSettings({
      change: ({ document }) => {
        document.accounts['warning-login'] = {
          provider: 'claude',
          folder: titan.folder({ name: 'warning-login' }),
          label: 'Second login',
        }
      },
    })
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          account: 'warning-login',
        }),
      ],
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Read the other account window'),
      quota: {
        status: 'allowed_warning',
        utilization: 0.95,
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-02-01T21:00:00Z') / 1000,
      },
    })
    await titan.chat({ text: 'Read the other account window' })
    await until({
      what: 'the second used account to warn independently',
      check: () => warningCount() === 3,
    })
    expect(warnings()).toEqual([
      'claude:test has 10% left of its week (resets 2099-01-01T21:00Z) · Titan uses it',
      'claude:test has 5% left of its week (resets 2099-02-01T21:00Z) · Titan uses it',
      'Second login has 5% left of its week (resets 2099-02-01T21:00Z) · Titan uses it',
    ])
    app.claude.plan({
      titan: titan.id,
      text: 'Read the session window',
      quota: {
        status: 'allowed_warning',
        utilization: 0.9,
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2099-02-01T21:00:00Z') / 1000,
      },
    })
    await titan.chat({text:'Read the session window'})
    await until({
      what:'the session window warning',
      check:()=> warningCount() === 4,
    })
    expect(warnings().at(-1)).toBe('Second login has 10% left of its 5-hour limit (resets 2099-02-01T21:00Z) · Titan uses it')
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
      match: ({ text }) => text.includes('Read a new disabled window'),
      quota: {
        status: 'allowed_warning',
        utilization: 0.99,
        rateLimitType: 'seven_day',
        resetsAt: Date.parse('2099-03-01T21:00:00Z') / 1000,
      },
    })
    const disabled = await titan.owner({
      args: [
        'send',
        '--text',
        'Read a new disabled window',
      ],
    })
    await until({
      what: 'the disabled warning turn to finish',
      check: () => {
        const messages = loadTitan({ titanId: titan.id }).state.titanMessages

        return messages?.find(message => message.id === disabled.message)?.received
      },
    })
    expect(warningCount()).toBe(4)
    const worker = await startWorker({
      titan,
      key: 'warning-keeps-dispatch',
    })
    expect(worker.worker.provider).toBe('claude')
  },
)

test(
  'a low limit shows once in the chat of each worker on that account, with the Titan\'s words, and in no other worker\'s chat',
  async () => {
    const titan = await app.titan()
    const quota = ({ used }: { used: number }) => ({
      status: 'allowed_warning' as const,
      utilization: used,
      rateLimitType: 'five_hour' as const,
      resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
    })
    const early = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for early'),
      hold: true,
    })
    const elsewhere = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for elsewhere'),
      hold: true,
    })
    onTestFinished(() => {
      early.release()
      elsewhere.release()
    })
    await startWorker({
      titan,
      key: 'early',
    })
    await startWorker({
      titan,
      key: 'elsewhere',
      harness: 'codex',
    })
    const tasks = Object.fromEntries(await Promise.all([
      'early',
      'elsewhere',
    ].map(async key => [
      (await titan.task({ key })).id,
      key,
    ])))
    const lines = () => readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).flatMap(event => event.type === 'titan.message' && event.data.text.includes('% left of its ') ? [
      {
        chat: event.data.task ? tasks[event.data.task] ?? 'late' : 'titan',
        text: event.data.text,
      },
    ] : [])
    const words = 'claude:test has 10% left of its 5-hour limit (resets 2099-01-01T21:00Z)'
    app.claude.plan({
      titan: titan.id,
      text: 'Reach the low limit',
      quota: quota({ used: 0.9 }),
    })
    await titan.chat({ text: 'Reach the low limit' })
    await until({
      what: 'the line in both chats of the account',
      check: () => lines().length === 2,
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for late'),
      quota: quota({ used: 0.93 }),
    })
    const { worker: late } = await startWorker({
      titan,
      key: 'late',
    })
    await until({
      what: 'the late worker to finish',
      check: () => late.answered === 1,
    })
    const earlyTask = (await titan.task({ key: 'early' })).id
    expect(lines()).toEqual([
      {
        chat: 'titan',
        text: `${words} · Titan and 1 worker use it: [@early](othrys-task:${earlyTask})`,
      },
      ...[
        'early',
        'late',
      ].map(chat => ({
        chat,
        text: words,
      })),
    ])
    const told = () => late.received.filter(text => text.includes(words))
    expect(told()).toEqual([])

    for (const text of [
      'First note for late',
      'Second note for late',
    ]) {
      await titan.owner({
        args: [
          'task',
          'send',
          'late',
          '--harness',
          'claude',
          '--text',
          text,
        ],
      })
      await until({
        what: `the late worker to answer: ${text}`,
        check: () => {
          const heard = late.received.some(input => input.includes(text))

          return heard && late.answered === late.received.length
        },
      })
    }

    expect(told()).toHaveLength(1)
    expect(told()[0]).toContain('First note for late')
    const pending = loadTitan({ titanId: titan.id }).state.contextNotes ?? []
    expect(pending.filter(note => note.text.includes('% left of its '))).toEqual([])
  },
)

test(
  'a limit shows only in the Titan whose agent or workers use the account now, and says which',
  async () => {
    const quiet = await app.titan()
    const busy = await app.titan()
    editSettings({
      change: ({ document }) => {
        document.poleis = {
          personal: {
            folders: [],
            accounts: [
              'codex:test',
              'claude:test',
            ],
          },
          work: {
            folders: [],
            accounts: ['claude:test'],
          },
        }
        document.titans[quiet.id]!.polis = 'personal'
        document.titans[busy.id]!.polis = 'work'
      },
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.poleis
        delete document.titans[quiet.id]!.polis
        delete document.titans[busy.id]!.polis
      },
    }))
    const page = await quiet.page()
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
    const { worker: idle } = await startWorker({
      titan: quiet,
      key: 'idle-here',
    })
    await until({
      what: 'the worker of the quiet Titan to finish its turn',
      check: () => idle.answered === 1,
    })
    const lines = ({ titan }: { titan: Titan }) => readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).flatMap(event => event.type === 'titan.message' && event.data.text.includes('% left of its ') ? [
      {
        task: event.data.task,
        waiting: event.data.quotaAccount !== undefined,
        text: event.data.text,
      },
    ] : [])
    const windows = join(
      idle.env.CLAUDE_CONFIG_DIR!,
      'windows',
    )
    writeFileSync(
      windows,
      JSON.stringify([
        {
          label: 'session',
          percentRemaining: 9,
          resetsAt: '2099-01-01T21:00:00Z',
        },
      ]),
    )
    onTestFinished(() => rmSync(
      windows,
      { force: true },
    ))
    const refresh = ({
      titan,
      key,
    }: {
      titan: Titan
      key: string
    }) => titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        key,
        '--force',
      ],
    })
    await refresh({
      titan: quiet,
      key: 'idle-here',
    })
    expect(lines({ titan: quiet })).toEqual([])

    for (const key of [
      'busy-one',
      'busy-two',
    ]) {
      app.claude.plan({
        titan: busy.id,
        match: ({ text }) => text.includes(`Brief for ${key}`),
        hold: true,
      })
      await startWorker({
        titan: busy,
        key,
      })
    }

    const one = await busy.task({ key: 'busy-one' })
    const two = await busy.task({ key: 'busy-two' })
    const low = 'claude:test has 9% left of its 5-hour limit (resets 2099-01-01T21:00Z)'
    const users = `2 workers use it: [@busy-one](othrys-task:${one.id}), [@busy-two](othrys-task:${two.id})`
    await refresh({
      titan: busy,
      key: 'busy-one',
    })
    expect(lines({ titan: busy })).toEqual([
      {
        task: undefined,
        waiting: false,
        text: `${low} · ${users}`,
      },
      ...[
        one.id,
        two.id,
      ].map(task => ({
        task,
        waiting: false,
        text: low,
      })),
    ])

    app.claude.plan({
      titan: busy.id,
      match: ({ text }) => text.includes('Reach the end of the account'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    await busy.owner({
      args: [
        'send',
        '--text',
        'Reach the end of the account',
      ],
    })
    const out = 'claude:test has 0% left of its 5-hour limit (resets 2099-01-01T21:00Z)'
    const outLines = ({ titan }: { titan: Titan }) => lines({ titan })
      .filter(line => line.text.startsWith(out))
    await until({
      what: 'both lines about the account that ran out',
      check: () => outLines({ titan: busy }).length === 2,
    })
    expect(outLines({ titan: busy })).toEqual([
      {
        task: undefined,
        waiting: false,
        text: `${out} · Titan and ${users}. I'll resume then. To continue now, switch my agent below.`,
      },
      {
        task: undefined,
        waiting: true,
        text: `${out}. Waiting cards: ${one.id} (busy-one), ${two.id} (busy-two).`,
      },
    ])
    await quiet.owner({
      args: [
        'task',
        'rename',
        'idle-here',
        '--title',
        'Renamed while the account is out',
      ],
    })
    expect(lines({ titan: quiet })).toEqual([])

    const idleId = (await quiet.task({ key: 'idle-here' })).id

    const status = () => {
      const { state } = app.home().scopes[quiet.id]!

      return observedStatus({
        card: state.cards[idleId],
        state: {
          ...state,
          eventIds: {},
        },
      }).text
    }

    await until({
      what: 'the page of the quiet Titan to know the account is out',
      check: () => app.home().scopes[quiet.id]?.state.accountWaits?.['claude:test'],
    })
    expect(status()).toBe('idle')
    await quiet.owner({
      args: [
        'task',
        'send',
        'idle-here',
        '--harness',
        'claude',
        '--text',
        'Work that has to wait',
      ],
    })
    await until({
      what: 'the card to wait once it has work for the account',
      check: () => status().startsWith('Waiting · claude:test has 0% left of its 5-hour limit'),
    })
    await until({
      what: 'the item naming the card that waits now',
      check: () => lines({ titan: quiet }).length === 1,
    })
    expect(lines({ titan: quiet })).toEqual([
      {
        task: undefined,
        waiting: true,
        text: `${out}. Waiting cards: ${idleId} (Renamed while the account is out).`,
      },
    ])
  },
)

test(
  'the existing Titan agent picker releases waiting messages on another account immediately',
  async () => {
    const titan = await app.titan()
    const { folder: workerFolder } = await startWorker({
      titan,
      key: 'card-switch',
    })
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
    await titan.owner({
      args: [
        'task',
        'send',
        'card-switch',
        '--harness',
        'codex',
        '--account',
        'codex:test',
        '--text',
        'Continue this card on its selected account',
        '--event-id',
        'quota-card-switch',
      ],
    })
    await until({
      what: 'the waiting card to start immediately on its selected account',
      check: () => received({
        harness: 'codex',
        folder: workerFolder,
      }).some(text => text.includes('Continue this card on its selected account')),
    })
    expect(received({
      harness: 'codex',
      folder: workerFolder,
    }).filter(text => text.includes('Continue this card on its selected account'))).toHaveLength(1)
    await until({
      what: 'the selected-account message receipt to be durably delivered',
      check: () => readEvents({
        titanId: titan.id,
        types: ['card.replied'],
      })
        .some(event => event.type === 'card.replied' && event.data.reply === 'quota-card-switch' && event.data.state === 'delivered'),
    })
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

test(
  'a helper on another account can work while Titan waits, and its own quota ends its batch once',
  async () => {
    const titan = await app.titan()
    const { worker } = await startWorker({
      titan,
      key: 'helper-quota',
    })
    await until({
      what: 'the worker launch to finish',
      check: () => worker.answered === 1,
    })
    const task = await titan.task({ key: 'helper-quota' })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Wait before helper work'),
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
        'Wait before helper work',
      ],
    })
    await until({
      what: 'Titan to wait on its account',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          helper: {
            harness: 'codex',
            model: 'gpt-6-luna',
            account: 'codex:test',
          },
        }),
      ],
    })
    const helper = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      hold: true,
      rateLimits: {
        rateLimitReachedType: 'secondary',
        primary: {
          usedPercent: 100,
          windowDurationMins: 300,
          resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
        },
        secondary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: Date.parse('2099-01-07T21:00:00Z') / 1000,
        },
      },
    })
    onTestFinished(() => helper.release())
    await workerLine({
      titan,
      key: task.id,
      line: 'blocked: Inspect the synthetic build failure',
    })
    await until({
      what: 'the healthy helper account to start and record its own quota refusal',
      check: () => app.home().scopes[titan.id]?.state.accountWaits?.['codex:test'],
    })
    expect(waits()['codex:test']).toMatchObject({
      limit: 'account',
      until: '2099-01-07T21:00:00.000Z',
    })
    await until({
      what: 'the limited helper batch to finish',
      check: () => readEvents({
        titanId: titan.id,
        types: ['titan.helper-finished'],
      }).some(event => event.type === 'titan.helper-finished' && event.data.error?.includes('quota')),
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'blocked: The same synthetic result still needs inspection',
    })
    await app.restart({ restored: { id: titan.id } })
    expect(app.codex.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR?.startsWith('helper:'))).toHaveLength(1)
    const secondFolder = titan.folder({ name: 'other-helper-login' })
    editSettings({
      change: ({ document }) => {
        document.accounts['other-helper'] = {
          provider: 'codex',
          folder: secondFolder,
        }
      },
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          helper: {
            harness: 'codex',
            model: 'gpt-6-luna',
            account: 'other-helper',
          },
        }),
      ],
    })
    app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: JSON.stringify({
        outcomes: [
          {
            task: task.id,
            audience: 'routine',
            silent: false,
            summary: 'Inspected the synthetic build result.',
          },
        ],
      }),
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'blocked: Inspect the result using the selected helper account',
    })
    await until({
      what: 'another helper account to finish despite both earlier waits',
      check: () => {
        const sessions = app.codex.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)

        return sessions.some(session =>
          session.env.CODEX_HOME === secondFolder && session.answered > 0)
      },
    })
    expect(waits()['claude:test']).toBeDefined()
    expect(waits()['codex:test']).toBeDefined()
    expect(waits()['other-helper']).toBeUndefined()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ helper: 'off' }),
      ],
    })
  },
)

test(
  'the composer reads a signed-out or failing login again only after a growing wait, and refresh reads it at once',
  async () => {
    const titan = await app.titan()
    const { worker } = await startWorker({
      titan,
      key: 'quiet-reads',
    })
    const login = worker.env.CLAUDE_CONFIG_DIR!
    const reads = join(
      login,
      'quota-reads',
    )
    const mark = ({
      name,
      on = false,
    }: {
      name: string
      on?: boolean
    }) => on ? writeFileSync(
      join(
        login,
        name,
      ),
      '',
    ) : rmSync(
      join(
        login,
        name,
      ),
      { force: true },
    )
    onTestFinished(() => {
      for (const name of [
        'signed-out',
        'unreadable',
        'quota-reads',
      ]) {
        mark({ name })
      }
    })
    const refresh = ({ force = false }: { force?: boolean } = {}) => titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        'quiet-reads',
        ...force ? ['--force'] : [],
      ],
    })

    await refresh({ force: true })
    const clock = useFakeClock({
      now: '2020-01-01T10:00:00Z',
      dateOnly: true,
    })

    const readsAt = async ({ at }: { at: string }) => {
      clock.set({ at })
      await refresh()

      return existsSync(reads) ? readFileSync(
        reads,
        'utf8',
      ).trim()
        .split('\n').length : 0
    }

    mark({
      name: 'signed-out',
      on: true,
    })
    mark({ name: 'quota-reads' })
    await refresh({ force: true })
    expect(await readsAt({ at: '2020-01-01T10:04:59Z' })).toBe(1)
    expect(await readsAt({ at: '2020-01-01T10:05:00Z' })).toBe(2)
    expect(await readsAt({ at: '2020-01-01T10:14:59Z' })).toBe(2)

    mark({ name: 'signed-out' })
    mark({
      name: 'unreadable',
      on: true,
    })
    expect(await readsAt({ at: '2020-01-01T10:15:00Z' })).toBe(3)
    expect(await readsAt({ at: '2020-01-01T10:19:00Z' })).toBe(3)
    clock.set({ at: '2020-01-01T10:20:00Z' })
    await refresh({ force: true })
    expect(await readsAt({ at: '2020-01-01T10:49:59Z' })).toBe(4)

    mark({ name: 'unreadable' })
    expect(await readsAt({ at: '2020-01-01T10:50:00Z' })).toBe(5)
    expect(await readsAt({ at: '2020-01-01T10:54:59Z' })).toBe(5)
  },
)

const OLD_MESSAGES = [
  'old go-ahead to merge',
  '/synthetic-old-command',
  'old go-ahead to deploy',
]

const titanSessions = ({ titan }: { titan: Titan }) => app.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')

const titanSettled = ({ titan }: { titan: Titan }) => until({
  what: 'Titan to finish its turns',
  check: () => {
    const queue = app.home().scopes[titan.id]?.queue?.chat

    return queue !== undefined && !queue.working && !queue.holding && titanSessions({ titan })
      .every(session => session.closed || session.answered === session.received.length)
  },
})

const send = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'send',
    '--text',
    text,
  ],
})

const heard = ({
  titan,
  texts,
}: {
  titan: Titan
  texts: string[]
}) => titanSessions({ titan }).flatMap(session => session.received)
  .flatMap(input => texts.filter(text => input.includes(text)))

async function titanWithOldMessages() {
  const titan = await app.titan()
  await appendOldMessages({
    titanId: titan.id,
    texts: OLD_MESSAGES,
  })
  await send({
    titan,
    text: 'A later turn that finished',
  })
  await until({
    what: 'the turn after the old messages',
    check: () => heard({
      titan,
      texts: ['A later turn that finished'],
    }).length === 1,
  })
  await titanSettled({ titan })

  return titan
}

async function runOutOfQuota({
  titan,
  key,
  resetsAt,
}: {
  titan: Titan
  key: string
  resetsAt?: string
}) {
  app.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
    quota: {
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: resetsAt === undefined ? undefined : Date.parse(resetsAt) / 1000,
    },
  })
  await startWorker({
    titan,
    key,
  })
  await until({
    what: 'the account to run out',
    check: () => app.home().scopes[titan.id]?.state.accountWaits?.['claude:test'],
  })
}

test(
  'one message sent while the account is out arrives alone after the reset, whatever older messages have no receipt',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await titanWithOldMessages()
    await runOutOfQuota({
      titan,
      key: 'old-messages',
      resetsAt: '2026-12-24T01:00:01Z',
    })
    await send({
      titan,
      text: 'How are things?',
    })
    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the waiting message after the reset',
      check: () => heard({
        titan,
        texts: ['How are things?'],
      }).length > 0,
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts: [
        ...OLD_MESSAGES,
        'How are things?',
      ],
    })).toEqual(['How are things?'])
  },
)

test(
  'a message that tries an account with no known reset again goes without older messages that have no receipt',
  async () => {
    const titan = await titanWithOldMessages()
    await runOutOfQuota({
      titan,
      key: 'unknown-reset',
    })
    await send({
      titan,
      text: 'Try the account again',
    })
    await until({
      what: 'the attempt to clear the wait',
      check: () => !waits()['claude:test'],
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts: [
        ...OLD_MESSAGES,
        'Try the account again',
      ],
    })).toEqual(['Try the account again'])
  },
)

test(
  'marks an older version put on every old message never send them, while a message it really kept waiting arrives once',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await titanWithOldMessages()
    await runOutOfQuota({
      titan,
      key: 'older-marks',
      resetsAt: '2026-12-24T02:00:00Z',
    })
    await send({
      titan,
      text: 'Sent during the limit',
    })
    await markEveryOldMessage({ titanId: titan.id })
    await app.restart({
      restored: { id: titan.id },
      whileStopped: () => legacyQuotaMarks({ titan: titan.id }),
    })
    expect(loadTitan({ titanId: titan.id }).state.titanMessages
      ?.filter(message => message.quotaWaiting).map(message => message.text)).toEqual([
      ...OLD_MESSAGES,
      'Sent during the limit',
    ])
    await app.restart({
      restored: { id: titan.id },
      whileStopped: () => {
        clock.set({ at: '2026-12-24T03:00:00Z' })
      },
    })
    await until({
      what: 'the message sent during the limit',
      check: () => heard({
        titan,
        texts: ['Sent during the limit'],
      }).length > 0,
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts: [
        ...OLD_MESSAGES,
        'Sent during the limit',
      ],
    })).toEqual(['Sent during the limit'])
  },
)

test(
  'messages held together behind a compaction after a reset arrive once and each get their receipt',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await send({
      titan,
      text: 'Open the session',
    })
    await titanSettled({ titan })
    await runOutOfQuota({
      titan,
      key: 'held-block',
      resetsAt: '2026-12-24T01:00:01Z',
    })
    const texts = [
      '/compact',
      'first behind the compaction',
      'second behind the compaction',
    ]

    for (const text of texts) {
      await send({
        titan,
        text,
      })
    }

    const compacting = app.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => compacting.release())
    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the block to wait behind the compaction',
      check: () => app.home().scopes[titan.id]?.queue?.chat?.compactInputs
        .some(input => input.text.includes('second behind the compaction')),
    })
    compacting.release()
    await until({
      what: 'a receipt for every message of the block',
      check: () => (loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
        .filter(message => message.text.endsWith('behind the compaction') && message.received).length === 2,
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts,
    })).toEqual(texts)
  },
)

test(
  'a message whose turn finished without a receipt is not sent again when the account runs out later',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const texts = [
      'Answered without a receipt',
      'Sent during the later limit',
    ]
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Answered without a receipt'),
      withoutReceipt: true,
    })
    await send({
      titan,
      text: 'Answered without a receipt',
    })
    await until({
      what: 'the turn to run',
      check: () => heard({
        titan,
        texts,
      }).length === 1,
    })
    await titanSettled({ titan })
    expect(loadTitan({ titanId: titan.id }).state.titanMessages
      ?.find(message => message.text === 'Answered without a receipt')?.received).toBeUndefined()
    await runOutOfQuota({
      titan,
      key: 'later-limit',
      resetsAt: '2026-12-24T01:00:01Z',
    })
    await send({
      titan,
      text: 'Sent during the later limit',
    })
    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the message sent during the later limit',
      check: () => heard({
        titan,
        texts: ['Sent during the later limit'],
      }).length > 0,
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts,
    })).toEqual(texts)
  },
)

test(
  'a message Titan has not taken yet when another agent uses up its account arrives once after the reset',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const running = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('A long turn'),
      hold: true,
    })
    onTestFinished(() => running.release())
    await send({
      titan,
      text: 'A long turn',
    })
    await until({
      what: 'the long turn to run',
      check: () => heard({
        titan,
        texts: ['A long turn'],
      }).length === 1,
    })
    await send({
      titan,
      text: 'Sent into the long turn',
    })
    await until({
      what: 'the later message to reach the agent',
      check: () => titanSessions({ titan }).some(session =>
        session.arrivedPrompts?.some(text => text.includes('Sent into the long turn'))),
    })
    await runOutOfQuota({
      titan,
      key: 'shared-account',
      resetsAt: '2026-12-24T01:00:01Z',
    })
    await until({
      what: 'Titan to stop with the account',
      check: () => titanSessions({ titan }).every(session => session.closed),
    })
    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the message after the reset',
      check: () => heard({
        titan,
        texts: ['Sent into the long turn'],
      }).length > 0,
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts: ['Sent into the long turn'],
    })).toHaveLength(1)
  },
)

test(
  'a queued message and a sent one each arrive once after the reset, and the queue writes no loop while the account is out',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await runOutOfQuota({
      titan,
      key: 'queued-message',
      resetsAt: '2026-12-24T02:00:00Z',
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Queued during the limit',
        '--queue',
      ],
    })
    await send({
      titan,
      text: 'Sent after the queued one',
    })
    await app.restart({
      restored: { id: titan.id },
      whileStopped: () => {
        clock.set({ at: '2026-12-24T03:00:00Z' })
      },
    })
    const texts = [
      'Queued during the limit',
      'Sent after the queued one',
    ]
    await until({
      what: 'both messages after the reset',
      check: () => heard({
        titan,
        texts,
      }).length > 1,
    })
    await titanSettled({ titan })
    expect(heard({
      titan,
      texts,
    }).toSorted()).toEqual(texts)
    expect(readEvents({
      titanId: titan.id,
      types: ['message.queue'],
    }).length).toBeLessThan(5)
  },
)

test(
  'the end of a usage limit leaves done and cancelled tasks asleep, also once reopened, and continues the one reopened before it',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const keys = [
      'done',
      'cancelled',
      'reopened',
    ]
    const folders = new Map<string, string>()

    for (const key of keys) {
      const held = app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(`Brief for ${key}`),
        hold: true,
      })
      onTestFinished(() => held.release())
      folders.set(
        key,
        (await startWorker({
          titan,
          key,
        })).folder,
      )
    }

    const heardBy = ({ key }: { key: string }) => received({
      harness: 'claude',
      folder: folders.get(key),
    })
    const tasks = new Map(await Promise.all(keys.map(async key => [
      key,
      (await titan.task({ key })).id as string,
    ] as const)))

    const interrupted = () => {
      const { cards } = loadTitan({ titanId: titan.id }).state

      return keys.filter(key => cards[tasks.get(key)!]?.interruptedWork)
    }

    await runOutOfQuota({
      titan,
      key: 'last-turn',
      resetsAt: '2026-12-24T02:00:00Z',
    })
    await until({
      what: 'every worker to stop for the limit',
      check: () => interrupted().length === keys.length
        && app.claude.sessions.filter(session => [...folders.values()].includes(session.cwd))
          .every(session => session.closed),
    })

    for (const key of keys) {
      await titan.owner({
        args: [
          'outcome',
          key,
          key === 'done' ? 'done' : 'cancelled',
        ],
      })
    }

    await titan.owner({
      args: [
        'outcome',
        'reopened',
        '--clear',
      ],
    })
    expect(interrupted()).toEqual(keys)
    await app.restart({
      restored: { id: titan.id },
      whileStopped: () => {
        clock.set({ at: '2026-12-24T03:00:00Z' })
      },
    })
    await until({
      what: 'the reopened task to continue after the reset',
      check: () => heardBy({ key: 'reopened' }).some(text => text.includes('Read the current task state and continue')),
    })
    await until({
      what: 'the reset to settle what the limit stopped',
      check: () => interrupted().length === 0,
    })
    expect(heardBy({ key: 'done' })).toHaveLength(1)
    expect(heardBy({ key: 'cancelled' })).toHaveLength(1)

    await titan.owner({
      args: [
        'outcome',
        'cancelled',
        '--clear',
      ],
    })

    for (const key of [
      'done',
      'cancelled',
    ]) {
      await titan.owner({
        args: [
          'task',
          'send',
          key,
          '--harness',
          'claude',
          '--text',
          `Explain the ${key} result`,
        ],
      })
      await until({
        what: 'a message sent on purpose to arrive',
        check: () => heardBy({ key }).some(text => text.includes(`Explain the ${key} result`)),
      })
      expect(heardBy({ key })).toHaveLength(2)
      expect(heardBy({ key })[1]).not.toContain('Resumed after a pause')
    }
  },
)

test(
  'agents a usage limit held back go on one after another, whether resumed or by a waiting message, while a new message starts its agent at once',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const resumed = [
      'first',
      'second',
    ]
    const folders = new Map<string, string>()

    for (const key of resumed) {
      const held = app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(`Brief for ${key}`),
        hold: true,
      })
      onTestFinished(() => held.release())
      folders.set(
        key,
        (await startWorker({
          titan,
          key,
        })).folder,
      )
    }

    const messaged = await startWorker({
      titan,
      key: 'messaged',
    })
    const other = await startWorker({
      titan,
      key: 'other',
      harness: 'codex',
    })
    await runOutOfQuota({
      titan,
      key: 'last-turn',
      resetsAt: '2026-12-24T01:00:05Z',
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'messaged',
        '--harness',
        'claude',
        '--text',
        'Go on after the limit',
      ],
    })
    folders.set(
      'messaged',
      messaged.folder,
    )
    await until({
      what: 'the working agents to stop for the limit',
      check: () => {
        const { cards } = loadTitan({ titanId: titan.id }).state

        const stopped = Object.values(cards).filter(card => card.interruptedWork).length
        const resumedSessions = app.claude.sessions
          .filter(session => resumed.some(key => folders.get(key) === session.cwd))
        const closed = resumedSessions.every(session => session.closed)

        return stopped >= resumed.length && closed
      },
    })
    const heardAgain = ({ key }: { key: string }) => received({
      harness: 'claude',
      folder: folders.get(key),
    }).some(text => text.includes('Read the current task state and continue') || text.includes('Go on after the limit'))
    const awake = () => [...folders.keys()].filter(key => heardAgain({ key })).length

    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the first agent to go on',
      check: () => awake() > 0,
    })
    expect(awake()).toBe(1)
    await titan.owner({
      args: [
        'task',
        'send',
        'other',
        '--harness',
        'codex',
        '--text',
        'A new message meanwhile',
      ],
    })
    await until({
      what: 'the new message to start its agent',
      check: () => received({
        harness: 'codex',
        folder: other.folder,
      }).some(text => text.includes('A new message meanwhile')),
    })
    expect(awake()).toBeLessThan(folders.size)

    for (const count of [
      2,
      3,
    ]) {
      await until({
        what: `${count} agents to go on`,
        check: () => awake() >= count,
      })
      expect(awake()).toBe(count)
    }
  },
)

const quotaWindows = ({
  worker,
  windows,
}: {
  worker: Awaited<ReturnType<Titan['startTask']>>['worker']
  windows: {
    label: string
    percentRemaining: number
    resetsAt: string
  }[]
}) => {
  const path = join(
    (worker.env.CLAUDE_CONFIG_DIR ?? worker.env.CODEX_HOME)!,
    'windows',
  )
  writeFileSync(
    path,
    JSON.stringify(windows),
  )
  onTestFinished(() => rmSync(
    path,
    { force: true },
  ))
}

async function hitLimitWithoutReset({
  titan,
  key,
  harness,
  worker,
}: {
  titan: Titan
  key: string
  harness: 'claude' | 'codex'
  worker: Awaited<ReturnType<Titan['startTask']>>['worker']
}) {
  const plan = {
    titan: titan.id,
    match: ({ text }: { text: string }) => text.includes('Reach the limit'),
  }

  if (harness === 'claude') {
    app.claude.plan({
      ...plan,
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
      },
    })
  } else {
    app.codex.plan({
      ...plan,
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
    })
  }

  await titan.owner({
    args: [
      'task',
      'send',
      key,
      '--harness',
      harness,
      '--text',
      'Reach the limit',
    ],
  })
  await until({
    what: 'the refused worker to stop',
    check: () => worker.closed
      && loadTitan({ titanId: titan.id }).state.accountWaits?.[`${harness}:test`],
  })
}

const refreshUsage = ({ titan }: { titan: Titan }) => titan.owner({
  args: [
    'usage',
    '--refresh',
  ],
})

const continuedWork = ({
  harness,
  folder,
}: {
  harness: 'claude' | 'codex'
  folder: string
}) => {
  const texts = received({
    harness,
    folder,
  })
  const limited = texts.findIndex(text => text.includes('Reach the limit'))

  return limited >= 0 && texts.length > limited + 1
}

test.each([
  { harness: 'claude' },
  { harness: 'codex' },
] as const)(
  'othrys usage --refresh that finds quota again ends the wait of a $harness account and continues its worker',
  async ({ harness }) => {
    const titan = await app.titan()
    const key = `refreshed-${harness}`
    const {
      worker,
      folder,
    } = await titan.startTask({
      key,
      harness,
    })
    await hitLimitWithoutReset({
      titan,
      key,
      harness,
      worker,
    })
    expect(waits()[`${harness}:test`].until).toBeUndefined()
    quotaWindows({
      worker,
      windows: [
        {
          label: 'session',
          percentRemaining: 100,
          resetsAt: '2099-01-01T21:00:00Z',
        },
        {
          label: 'week',
          percentRemaining: 53,
          resetsAt: '2099-01-07T21:00:00Z',
        },
      ],
    })
    await refreshUsage({ titan })
    expect(waits()[`${harness}:test`]).toBeUndefined()
    await until({
      what: 'the worker to continue',
      check: () => continuedWork({
        harness,
        folder,
      }),
    })
  },
)

test.each([
  {
    harness: 'claude',
    read: 'before',
    weekLeft: 53,
    reset: '2026-12-24T01:00:01.000Z',
  },
  {
    harness: 'codex',
    read: 'before',
    weekLeft: 53,
    reset: '2026-12-24T01:00:01.000Z',
  },
  {
    harness: 'claude',
    read: 'after',
    weekLeft: 53,
    reset: '2026-12-24T01:00:01.000Z',
  },
  {
    harness: 'codex',
    read: 'after',
    weekLeft: 0,
    reset: '2026-12-24T01:00:02.000Z',
  },
] as const)(
  'a $harness limit without a reset ends at the reset read $read it, with $weekLeft% of the week left',
  async ({
    harness,
    read,
    weekLeft,
    reset,
  }) => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const key = `known-reset-${harness}-${read}`
    const {
      worker,
      folder,
    } = await titan.startTask({
      key,
      harness,
    })
    quotaWindows({
      worker,
      windows: [
        {
          label: 'session',
          percentRemaining: 0,
          resetsAt: '2026-12-24T01:00:01.000Z',
        },
        {
          label: 'week',
          percentRemaining: weekLeft,
          resetsAt: '2026-12-24T01:00:02.000Z',
        },
      ],
    })

    if (read === 'before') {
      await refreshUsage({ titan })
    }

    await hitLimitWithoutReset({
      titan,
      key,
      harness,
      worker,
    })

    if (read === 'after') {
      await refreshUsage({ titan })
    }

    expect(waits()[`${harness}:test`].until).toBe(reset)
    expect(continuedWork({
      harness,
      folder,
    })).toBe(false)
    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the worker to continue after the reset',
      check: () => continuedWork({
        harness,
        folder,
      }),
    })
  },
)

const SECOND_ACCOUNT = 'claude:second'

function addSecondAccount({ titan }: { titan: Titan }) {
  editSettings({
    change: ({ document }) => {
      document.accounts[SECOND_ACCOUNT] = {
        provider: 'claude',
        folder: titan.folder({ name: 'second-account' }),
      }
    },
  })
}

async function stoppedByLimit({
  titan,
  key,
  account = 'claude:test',
  resetsAt = '2099-01-01T21:00:00Z',
}: {
  titan: Titan
  key: string
  account?: string
  resetsAt?: string
}) {
  app.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
    quota: {
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: Date.parse(resetsAt) / 1000,
    },
  })
  const started = await startWorker({
    titan,
    key,
    account,
  })
  await until({
    what: `${key} to stop for the limit of ${account}`,
    check: () => {
      const { state } = loadTitan({ titanId: titan.id })
      const card = Object.values(state.cards).find(saved => saved.key === key)

      return started.worker.closed && state.accountWaits?.[account] && card?.interruptedWork
    },
  })

  return started
}

const sendTo = ({
  titan,
  key,
  account,
  text,
}: {
  titan: Titan
  key: string
  account: string
  text: string
}) => titan.owner({
  args: [
    'task',
    'send',
    key,
    '--harness',
    'claude',
    '--account',
    account,
    '--text',
    text,
  ],
})

const accountOf = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const cards = Object.values(loadTitan({ titanId: titan.id }).state.cards)

  return cards.find(card => card.key === key)?.agent?.account
}

const sessionsIn = ({ folder }: { folder: string }) =>
  app.claude.sessions.filter(session => session.cwd === folder)

test(
  'a start that names an account with room moves a task its limit stopped, and the old account coming back wakes nothing',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    addSecondAccount({ titan })
    const {
      worker,
      folder,
    } = await stoppedByLimit({
      titan,
      key: 'moved',
      resetsAt: '2026-12-24T01:00:01Z',
    })
    await sendTo({
      titan,
      key: 'moved',
      account: 'claude:test',
      text: 'Also check the totals',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'moved',
        '--harness',
        'claude',
        '--account',
        SECOND_ACCOUNT,
      ],
    })
    const heardByNext = () => sessionsIn({ folder })[1]?.received ?? []
    await until({
      what: 'the waiting message to reach the session on the second account',
      check: () => heardByNext().some(text => text.includes('Also check the totals')),
    })
    expect(heardByNext()[0]).toContain(`Continue the work of the previous session "claude-code:${worker.id}".`)
    expect(accountOf({
      titan,
      key: 'moved',
    })).toBe(SECOND_ACCOUNT)

    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the first account to come back',
      check: () => waits()['claude:test'] === undefined,
    })
    await sendTo({
      titan,
      key: 'moved',
      account: SECOND_ACCOUNT,
      text: 'Sent after the first account came back',
    })
    await until({
      what: 'the last message',
      check: () => heardByNext().some(text => text.includes('Sent after the first account came back')),
    })
    expect(heardByNext()).toHaveLength(3)
    expect(sessionsIn({ folder })).toHaveLength(2)
  },
)

test(
  'a start that names an account that is out too says so and when it is back, and leaves the task as it was',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'stays',
    })
    await stoppedByLimit({
      titan,
      key: 'spends-second',
      account: SECOND_ACCOUNT,
      resetsAt: '2099-02-02T09:00:00Z',
    })
    const refusal = await titan.ownerRefused({
      args: [
        'task',
        'start',
        'stays',
        '--harness',
        'claude',
        '--account',
        SECOND_ACCOUNT,
      ],
    })
    expect(refusal.code).toBe('OUT_OF_QUOTA')
    expect(refusal.error).toContain(`${SECOND_ACCOUNT} has 0% left`)
    expect(refusal.error).toContain('resets 2099-02-02T09:00Z')
    expect(sessionsIn({ folder })).toHaveLength(1)
    expect(accountOf({
      titan,
      key: 'stays',
    })).toBe('claude:test')
  },
)

test(
  'an owner pause still holds a stopped task whose start names an account with room',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'paused-too',
    })
    const { id } = await titan.task({ key: 'paused-too' })
    await titan.owner({
      args: [
        'pause',
        '--task',
        id,
      ],
    })
    expect((await titan.ownerRefused({
      args: [
        'task',
        'start',
        'paused-too',
        '--harness',
        'claude',
        '--account',
        SECOND_ACCOUNT,
      ],
    })).code).toBe('PAUSED')
    expect(sessionsIn({ folder })).toHaveLength(1)
  },
)

test(
  'a start by level moves a task its limit stopped to the next account of the level that has room',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'by-level',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'by-level',
        '--level',
        'medium',
      ],
    })
    await until({
      what: 'a session on the next account',
      check: () => sessionsIn({ folder }).length === 2,
    })
    expect(accountOf({
      titan,
      key: 'by-level',
    })).toBe(SECOND_ACCOUNT)
  },
)

test(
  'a card message on another account takes the messages that wait for the spent account with it',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'by-message',
    })
    await sendTo({
      titan,
      key: 'by-message',
      account: 'claude:test',
      text: 'Written while the account was out',
    })
    await sendTo({
      titan,
      key: 'by-message',
      account: SECOND_ACCOUNT,
      text: 'Go on with the second account',
    })
    const heardByNext = () => (sessionsIn({ folder })[1]?.received ?? []).join('\n')
    await until({
      what: 'both messages to reach the session on the second account',
      check: () => heardByNext().includes('Go on with the second account'),
    })
    expect(heardByNext().indexOf('Written while the account was out')).toBeGreaterThanOrEqual(0)
    expect(heardByNext().indexOf('Written while the account was out'))
      .toBeLessThan(heardByNext().indexOf('Go on with the second account'))
    expect(sessionsIn({ folder })).toHaveLength(2)
  },
)
