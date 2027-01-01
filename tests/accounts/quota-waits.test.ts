// Runs for: apps/server/accounts, apps/server/agents, apps/server/memory, apps/server/messages, apps/server/pauses, apps/server/titan, apps/server/workers, apps/web/src/tasks
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { quietTryDue } from '#accounts/account-waits.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { useFakeClock } from '../setup/clock.ts'
import { legacyQuotaMarks } from '../setup/legacy.ts'
import { appendOldMessages, markEveryOldMessage } from '../setup/old-home.ts'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { forgetQuota, refuseTries, TRY_MESSAGE_MARK } from '../setup/quota.ts'
import { editSettings, limitAccounts, savedSettings } from '../setup/settings-file.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { workerLine } from '../setup/worker-log.ts'
import { observedStatus } from '#web-tasks/observed-status.ts'

// KEEP: A waiting Othrys schedules about 3 steps between two checks; one that keeps asking schedules over 50.
const BUSY_STEPS_PER_CHECK = 20
const WAITING_CHECKS = 50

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

const taken = ({
  titan,
  folder,
}: {
  titan: string
  folder?: string
}) => app.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan && (!folder || session.cwd === folder))
  .flatMap(session => session.received.filter((
    _,
    index,
  ) => !session.refused?.includes(index)))

function refuse({
  titan,
  text,
  limit = 'five_hour',
  resetsAt = '2099-01-01T21:00:00Z',
  repeat,
}: {
  titan: Titan
  text: string
  limit?: 'five_hour' | 'seven_day' | 'seven_day_opus'
  resetsAt?: string
  repeat?: boolean
}) {
  const plan = app.claude.plan({
    titan: titan.id,
    match: ({ text: prompt }) => prompt.includes(text),
    hold: true,
    repeat,
    quota: {
      status: 'rejected',
      rateLimitType: limit,
      resetsAt: Date.parse(resetsAt) / 1000,
    },
  })
  onTestFinished(() => plan.stop())

  return plan
}

const waitingTexts = ({ titan }: { titan: Titan }) =>
  (loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
    .filter(message => typeof message.quotaWaiting === 'string' && !message.received)
    .map(message => message.text)

const titanStopped = ({ titan }: { titan: Titan }) => app.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
  .every(session => session.closed)

async function sendRefused({
  titan,
  text,
  queue = false,
  ...limit
}: Parameters<typeof refuse>[0] & { queue?: boolean }) {
  refuse({
    titan,
    text,
    ...limit,
  })
  await titan.owner({
    args: [
      'send',
      '--text',
      text,
      ...queue ? ['--queue'] : [],
    ],
  })
  await until({
    what: `"${text}" to be tried, refused and put back in line`,
    check: () => waitingTexts({ titan }).includes(text) && titanStopped({ titan }),
  })
}

async function sendCardRefused({
  titan,
  key,
  text,
  tried = text,
  ...limit
}: Parameters<typeof refuse>[0] & {
  key: string
  tried?: string
}) {
  refuse({
    titan,
    text: tried,
    ...limit,
  })
  const ofTitan = () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)
  const refusals = () => ofTitan().flatMap(session => (session.refused ?? [])
    .filter(index => session.received[index]?.includes(tried)))
  const before = refusals().length
  await titan.owner({
    args: [
      'task',
      'send',
      key,
      '--harness',
      'claude',
      '--text',
      text,
    ],
  })
  await until({
    what: `"${text}" to be tried, refused and put back on its card`,
    check: () => {
      const cards = Object.values(loadTitan({ titanId: titan.id }).state.cards)
      const card = cards.find(saved => saved.key === key)
      const reply = card?.replies?.find(saved => saved.text === text)
      const onCard = app.claude.sessions.filter(session => session.cwd === card?.folder)
      const stopped = onCard.every(session => session.closed)

      const refused = refusals().length > before

      return refused && card?.interruptedWork && reply?.state === 'queued' && !reply.worker?.session && stopped
    },
  })
}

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
  'a refused Claude worker stops alone, others on its account go on, and one notice says so',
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
    const working = app.claude.plan({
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

    const sameAccount = await titan.agent({ cwd: titan.folder({ name: 'same-account' }) })
    expect(sameAccount.closed).toBe(false)

    for (const text of [
      'First while the account is out',
      'Second while the account is out',
    ]) {
      await sendRefused({
        titan,
        text,
        limit: 'seven_day',
      })
    }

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
    expect(reports[0].text).not.toContain('(same-account)')
    expect(reports[0].text).toContain('claude:test refused the last try, its week is used up (resets 2099-01-01T21:00Z)')
    expect(reports[0].text).not.toContain('(finished-before-limit)')
    expect(reports[0].text).not.toContain('(another-login)')
    const notices = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    })
      .filter(event => event.type === 'titan.message' && event.data.text.startsWith('claude:test refused the last try') && !event.data.quotaAccount)
    expect(notices).toHaveLength(1)
    expect(other.closed).toBe(false)
    working.release()
    await until({
      what: 'the other worker on that account to finish its turn',
      check: () => sameAccount.answered === 1,
    })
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
        text.includes('Waiting cards:') && text.includes('(limited)') && text.includes('21:00')),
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
    await sendRefused({
      titan,
      text: 'Continue after the model switch',
      limit: 'seven_day_opus',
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
      check: () => quotaNotice({ titanId: titan.id })?.startsWith('claude:test refused the last try, its Opus week is used up (resets '),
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
    expect(waits()['claude:test']).toMatchObject({
      limit:'Sonnet week',
      additionalLimits:[
        {
          limit:'Opus week',
          until:'2099-01-01T21:00:00.000Z',
        },
      ],
    })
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

    const resetsAt = '2026-12-22T11:00:00Z'
    await sendRefused({
      titan,
      text: '/synthetic-quota-command',
      resetsAt,
    })

    for (const suffix of [
      'first',
      'second',
      'third',
    ]) {
      await sendCardRefused({
        titan,
        key: 'ordered-recovery',
        text: `ordered-card-${suffix}`,
        tried: 'ordered-card-first',
        resetsAt,
      })
      await sendRefused({
        titan,
        text: `ordered-titan-${suffix}`,
        resetsAt,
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
    const cardInputs = () => taken({
      titan: titan.id,
      folder,
    }).flatMap(text => text.match(/ordered-card-(first|second|third)/g) ?? [])
    const titanInputs = () => taken({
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
      && session.received.some(text => text.includes('ordered-titan-first')) && !session.closed)!
    expect(receiving.received.at(-1)).toContain('ordered-titan-second')
    expect(receiving.received.at(-1)).toContain('ordered-titan-third')
    expect(receiving.answered).toBeLessThan(receiving.received.length)
    const command = taken({ titan: titan.id }).find(text => text.includes('/synthetic-quota-command'))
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
      await sendRefused({
        titan,
        text,
        resetsAt: '2026-12-22T11:00:00Z',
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
    const titanReceived = () => taken({ titan: titan.id })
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
    await until({
      what: 'the passed wait to be dropped',
      check: () => !waits()['claude:test'],
    })
    expect(received({
      harness: 'claude',
      folder,
    })).toHaveLength(2)
    expect((await titan.task({ key: 'reset-work' })).pause).toBeDefined()
  },
)

test(
  'a Codex refusal without a reset puts the owner\'s messages in line, and a later one that goes through brings them along',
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
    const texts = [
      'First Codex message',
      'Second Codex message',
      'Third Codex message',
    ]

    for (const text of texts.slice(
      0,
      2,
    )) {
      app.codex.plan({
        titan: titan.id,
        match: ({ text: prompt }) => prompt.includes(text),
        refuse: true,
        codexErrorInfo: 'usageLimitExceeded',
      })
      await titan.owner({
        args: [
          'send',
          '--text',
          text,
        ],
      })
      await until({
        what: `${text} to be refused and put in line`,
        check: () => waitingTexts({ titan }).includes(text),
      })
    }

    expect(waits()['codex:test'].until).toBeUndefined()
    const notices = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).filter(event => event.type === 'titan.message' && !event.data.quotaAccount
      && event.data.text.startsWith('codex:test refused the last try, its quota is used up'))
    expect(notices).toHaveLength(1)
    await titan.owner({
      args: [
        'send',
        '--text',
        texts[2]!,
      ],
    })
    await until({
      what: 'every message to be received once the account answers',
      check: () => {
        const messages = loadTitan({ titanId: titan.id }).state.titanMessages ?? []

        return texts.every(text => messages.find(message => message.text === text)?.received)
      },
    })
    expect(waits()['codex:test']).toBeUndefined()
  },
)

test(
  'a usage reading does not stop an account that answers, and one that shows room again sends the refused message at once',
  async () => {
    const titan = await app.titan()
    const {
      worker,
      folder,
    } = await titan.startTask({ key: 'readings' })
    const windows = join(
      worker.env.CLAUDE_CONFIG_DIR!,
      'windows',
    )
    const percent = join(
      worker.env.CLAUDE_CONFIG_DIR!,
      'percent',
    )
    onTestFinished(() => {
      for (const path of [
        windows,
        percent,
      ]) {
        rmSync(
          path,
          { force: true },
        )
      }
    })

    const readLeft = async ({ left }: { left: number }) => {
      writeFileSync(
        percent,
        String(left),
      )
      writeFileSync(
        windows,
        JSON.stringify([
          {
            label: 'session',
            percentRemaining: left,
            resetsAt: '2099-01-01T21:00:00Z',
          },
        ]),
      )
      await titan.owner({
        args: [
          'usage',
          '--refresh',
        ],
      })
    }

    await readLeft({ left: 0 })
    const session = await titan.chat({ text: 'Written while the reading says 0%' })
    await until({
      what: 'Titan to answer whatever the reading says',
      check: () => session.answered === session.received.length,
    })
    expect(app.home().scopes[titan.id]?.state.accountWaits?.['claude:test']).toBeUndefined()

    await sendCardRefused({
      titan,
      key: 'readings',
      text: 'Reach the limit',
    })
    const heardBefore = received({
      harness: 'claude',
      folder,
    }).length
    expect(waits()['claude:test']).toBeDefined()
    await readLeft({ left: 1 })
    await until({
      what: 'the refused message to go again and end the wait',
      check: () => received({
        harness: 'claude',
        folder,
      }).length > heardBefore && waits()['claude:test'] === undefined,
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
  'a low week of one model is told only to the workers on that model',
  async () => {
    const titan = await app.titan()

    for (const model of [
      'fable',
      'opus',
    ]) {
      const turn = app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(`Brief for on-${model}`),
        hold: true,
      })
      onTestFinished(() => turn.release())
      await startWorker({
        titan,
        key: `on-${model}`,
        model,
      })
    }

    const windows = join(
      savedSettings().accounts['claude:test']!.folder,
      'windows',
    )
    writeFileSync(
      windows,
      JSON.stringify([
        {
          label: 'Fable week',
          kind: 'model',
          percentRemaining: 9,
          resetsAt: '2099-01-01T21:00:00Z',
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
        'on-opus',
        '--force',
      ],
    })
    const { id } = await titan.task({ key: 'on-fable' })
    const low = 'claude:test has 9% left of its Fable week (resets 2099-01-01T21:00Z)'
    const told = readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).flatMap(event => event.type === 'titan.message' && event.data.text.includes('% left of its ') ? [
      {
        task: event.data.task,
        text: event.data.text,
      },
    ] : [])
    expect(told).toEqual([
      {
        task: undefined,
        text: `${low} · 1 worker uses it: [@on-fable](othrys-task:${id})`,
      },
      {
        task: id,
        text: low,
      },
    ])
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
        document.titans[quiet.id]!.accounts = [
          'codex:test',
          'claude:test',
        ]
        document.titans[busy.id]!.accounts = ['claude:test']
      },
    })
    onTestFinished(() => limitAccounts({}))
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
    }).flatMap(event => event.type === 'titan.message' && /% left of its |refused the last try/.test(event.data.text) ? [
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
    const out = 'claude:test refused the last try, its 5-hour limit is used up (resets 2099-01-01T21:00Z)'
    const outLines = ({ titan }: { titan: Titan }) => lines({ titan })
      .filter(line => line.text.startsWith(out))
    await until({
      what: 'the line about the account that refused Titan',
      check: () => outLines({ titan: busy }).length === 1,
    })
    expect(outLines({ titan: busy })).toEqual([
      {
        task: undefined,
        waiting: false,
        text: `${out} · Titan and ${users}. I keep trying, less often as time goes by, and go on once it answers. To continue now, switch my agent below.`,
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
      })
    }

    await until({
      what: 'the page of the quiet Titan to know the account is out',
      check: () => app.home().scopes[quiet.id]?.state.accountWaits?.['claude:test'],
    })
    expect(status().text).toBe('idle')
    await sendCardRefused({
      titan: quiet,
      key: 'idle-here',
      text: 'Work that has to wait',
    })
    await until({
      what: 'the card to wait once it has work for the account',
      check: () => status().details.startsWith('claude:test refused the last try, its 5-hour limit is used up'),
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
    await sendRefused({
      titan,
      text: 'Remember this while waiting',
      limit: 'seven_day',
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
      refuse: true,
      codexErrorInfo: 'usageLimitExceeded',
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
}) => titanSessions({ titan })
  .flatMap(session => session.received.filter((
    _,
    index,
  ) => !session.refused?.includes(index)))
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
    await sendRefused({
      titan,
      text: 'How are things?',
      resetsAt: '2026-12-24T01:00:01Z',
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
    await appendOldMessages({
      titanId: titan.id,
      texts: ['Sent during the limit'],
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
  'messages that wait while Titan compacts over a reset arrive once and each get their receipt',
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
      'first behind the compaction',
      'second behind the compaction',
    ]

    for (const text of texts) {
      await sendRefused({
        titan,
        text,
        resetsAt: '2026-12-24T01:00:01Z',
      })
    }

    const compacting = app.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => compacting.release())
    await send({
      titan,
      text: '/compact',
    })
    await until({
      what: 'Titan to compact while the messages wait',
      check: () => loadTitan({ titanId: titan.id }).state.cards.$titan?.compaction?.operations
        .some(operation => operation.state === 'running'),
    })
    clock.set({ at: '2026-12-24T01:01:00Z' })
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

test.each([
  {
    stop: false,
    action: 'saves and compacts',
  },
  {
    stop: true,
    action: 'stays stopped',
  },
])(
  'a /compact whose save the limit refuses $action after the reset',
  async ({ stop }) => {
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
      key: 'refused-save',
      resetsAt: '2026-12-24T01:00:01Z',
    })
    const save = 'Run the inscribe skill now'
    const behind = 'Sent behind the refused save'
    refuse({
      titan,
      text: save,
      resetsAt: '2026-12-24T01:00:01Z',
    })
    app.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await send({
      titan,
      text: '/compact',
    })
    await until({
      what: 'the save to be tried and refused',
      check: () => titanStopped({ titan }) && titanSessions({ titan }).some(session =>
        session.refused?.some(index => session.received[index]?.includes(save))),
    })
    await send({
      titan,
      text: behind,
    })
    const scheduled = vi.spyOn(
      globalThis,
      'setImmediate',
    )
    onTestFinished(() => scheduled.mockRestore())
    let checks = 0
    await until({
      what: 'Othrys to go on while the save waits for the reset',
      check: () => ++checks > WAITING_CHECKS,
    })
    expect(scheduled.mock.calls.length).toBeLessThan(WAITING_CHECKS * BUSY_STEPS_PER_CHECK)

    if (stop) {
      const result = await titan.owner({
        args: [
          'titan',
          'stop',
        ],
      })
      expect(result.stopped).toBe('titan')
      clock.set({ at: '2026-12-24T01:01:00Z' })
      await send({
        titan,
        text: 'Continue after the stopped save',
      })
      await until({
        what: 'the next owner message to arrive',
        check: () => taken({ titan: titan.id }).some(input =>
          input.includes('Continue after the stopped save')),
      })
      await titanSettled({ titan })
      expect(taken({ titan: titan.id }).some(input => input.includes(save))).toBe(false)
      expect(taken({ titan: titan.id }).some(input => input === '/compact')).toBe(false)
      expect(taken({ titan: titan.id }).some(input => input.includes(behind))).toBe(false)

      return
    }

    clock.set({ at: '2026-12-24T01:01:00Z' })
    await until({
      what: 'the message behind the compaction to get its receipt',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.some(message => message.text === behind && message.received),
    })
    await titanSettled({ titan })
    const steps = [
      save,
      '/compact',
      behind,
    ]
    const order = taken({ titan: titan.id })
      .flatMap(input => steps.find(step => input.includes(step)) ?? [])
    expect(order).toEqual(steps)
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
    await sendRefused({
      titan,
      text: 'Sent during the later limit',
      resetsAt: '2026-12-24T01:00:01Z',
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
  'Titan goes on with its turn, and takes the message waiting for it once, when another agent uses up the account',
  async () => {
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
      resetsAt: '2099-01-01T21:00:00Z',
    })
    expect(titanSessions({ titan }).some(session => !session.closed)).toBe(true)
    running.release()
    await until({
      what: 'the later message after the long turn',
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
    await sendRefused({
      titan,
      text: 'Queued during the limit',
      queue: true,
      resetsAt: '2026-12-24T02:00:00Z',
    })
    await sendRefused({
      titan,
      text: 'Sent after the queued one',
      resetsAt: '2026-12-24T02:00:00Z',
    })
    expect(received({
      harness: 'claude',
      titan: titan.id,
    }).filter(text => text.includes('Queued during the limit'))).toHaveLength(1)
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
  'queued messages that wait for the account go in the owner\'s order after the reset',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const running = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Sort the post'),
      hold: true,
    })
    onTestFinished(() => running.release())
    await send({
      titan,
      text: 'Sort the post',
    })
    await until({
      what: 'the turn to run',
      check: () => heard({
        titan,
        texts: ['Sort the post'],
      }).length === 1,
    })
    const texts = [
      'Answer the letters',
      'Pay the bills',
    ]
    const queued: string[] = []

    for (const text of texts) {
      const sent = await titan.owner({
        args: [
          'send',
          '--text',
          text,
          '--queue',
        ],
      })
      queued.push(sent.message as string)
    }

    await titan.owner({
      args: [
        'titan',
        'queue',
        queued[1]!,
        '--before',
        queued[0]!,
      ],
    })
    refuse({
      titan,
      text: 'Pay the bills',
      resetsAt: '2026-12-24T02:00:00Z',
    })
    running.release()
    await until({
      what: 'both messages to wait for the account',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.filter(message => queued.includes(message.id) && message.quotaWaiting).length === 2,
    })
    await app.restart({
      restored: { id: titan.id },
      whileStopped: () => {
        clock.set({ at: '2026-12-24T03:00:00Z' })
      },
    })
    await until({
      what: 'both messages after the reset',
      check: () => heard({
        titan,
        texts,
      }).length === 2,
    })
    const inputs = titanSessions({ titan }).flatMap(session => session.received)
      .join('\n')
    expect(inputs.lastIndexOf('Pay the bills')).toBeLessThan(inputs.lastIndexOf('Answer the letters'))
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
      refuse({
        titan,
        text: `Brief for ${key}`,
        resetsAt: '2026-12-24T02:00:00Z',
      })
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
    const messaged = await startWorker({
      titan,
      key: 'messaged',
    })
    const folders = new Map<string, string>()

    for (const key of resumed) {
      refuse({
        titan,
        text: `Brief for ${key}`,
        resetsAt: '2026-12-24T01:00:05Z',
      })
      folders.set(
        key,
        (await startWorker({
          titan,
          key,
        })).folder,
      )
    }

    const other = await startWorker({
      titan,
      key: 'other',
      harness: 'codex',
    })
    await sendCardRefused({
      titan,
      key: 'messaged',
      text: 'Go on after the limit',
      resetsAt: '2026-12-24T01:00:05Z',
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
    const heardAgain = ({ key }: { key: string }) => taken({
      titan: titan.id,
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
  refuse({
    titan,
    text: `Brief for ${key}`,
    resetsAt,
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

const nextSessions = ({
  folder,
  worker,
}: {
  folder: string
  worker: AgentSession
}) => app.claude.sessions.filter(session => session.cwd === folder
  && session.env.CLAUDE_CONFIG_DIR !== worker.env.CLAUDE_CONFIG_DIR)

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
    await sendCardRefused({
      titan,
      key: 'moved',
      text: 'Also check the totals',
      resetsAt: '2026-12-24T01:00:01Z',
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
    const heardByNext = () => nextSessions({
      folder,
      worker,
    }).flatMap(session => session.received)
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
    expect(nextSessions({
      folder,
      worker,
    })).toHaveLength(1)
  },
)

test(
  'a start on an account that is out too is tried there, waits when it is refused, and its card says so',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const {
      worker,
      folder,
    } = await stoppedByLimit({
      titan,
      key: 'tried-there',
    })
    await stoppedByLimit({
      titan,
      key: 'spends-second',
      account: SECOND_ACCOUNT,
      resetsAt: '2099-02-02T09:00:00Z',
    })
    refuse({
      titan,
      text: 'Continue the work of the previous session',
      resetsAt: '2099-02-02T09:00:00Z',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'tried-there',
        '--harness',
        'claude',
        '--account',
        SECOND_ACCOUNT,
      ],
    })

    const statusText = () => {
      const { state } = app.home().scopes[titan.id]!

      return observedStatus({
        card: Object.values(state.cards).find(card => card.key === 'tried-there'),
        state: {
          ...state,
          eventIds: {},
        },
      }).details
    }

    await until({
      what: 'the card to name the account that refused it now',
      check: () => statusText().startsWith(`${SECOND_ACCOUNT} refused the last try, its 5-hour limit is used up`),
    })
    expect(statusText()).toContain('trying again by itself')
    expect(nextSessions({
      folder,
      worker,
    }).flatMap(session => session.received)).toHaveLength(1)
  },
)

test(
  'an owner pause still holds a stopped task whose start names an account with room',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const {
      worker,
      folder,
    } = await stoppedByLimit({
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
    expect(nextSessions({
      folder,
      worker,
    })).toEqual([])
  },
)

test(
  'a start by level moves a task its limit stopped to the next account of the level that has room',
  async () => {
    const titan = await app.titan()
    addSecondAccount({ titan })
    const {
      worker,
      folder,
    } = await stoppedByLimit({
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
      check: () => nextSessions({
        folder,
        worker,
      }).length === 1,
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
    const {
      worker,
      folder,
    } = await stoppedByLimit({
      titan,
      key: 'by-message',
    })
    await sendCardRefused({
      titan,
      key: 'by-message',
      text: 'Written while the account was out',
    })
    await sendTo({
      titan,
      key: 'by-message',
      account: SECOND_ACCOUNT,
      text: 'Go on with the second account',
    })
    const heardByNext = () => nextSessions({
      folder,
      worker,
    }).flatMap(session => session.received)
      .join('\n')
    await until({
      what: 'both messages to reach the session on the second account',
      check: () => heardByNext().includes('Go on with the second account'),
    })
    expect(heardByNext().indexOf('Written while the account was out')).toBeGreaterThanOrEqual(0)
    expect(heardByNext().indexOf('Written while the account was out'))
      .toBeLessThan(heardByNext().indexOf('Go on with the second account'))
    expect(nextSessions({
      folder,
      worker,
    })).toHaveLength(1)
  },
)

async function runTitanOnCodex({ titan }: { titan: Titan }) {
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
}

const minutesLater = async ({
  titan,
  clock,
  at,
}: {
  titan: Titan
  clock: ReturnType<typeof useFakeClock>
  at: string
}) => {
  clock.set({ at })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Looked at ${at}`,
    ],
  })
}

test(
  'a limit that ends early without anybody telling Othrys ends at the next quiet try, and the stopped work goes on',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await runTitanOnCodex({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'ends-early',
    })
    const again = () => taken({
      titan: titan.id,
      folder,
    }).filter(text => text.includes('continue the work that was stopped'))
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:04:00Z',
    })
    expect(again()).toEqual([])
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:06:00Z',
    })
    await until({
      what: 'the stopped work to go on and the wait to end',
      check: () => again().length === 1 && waits()['claude:test'] === undefined,
    })
  },
)

const cardStatusOf = ({
  titan,
  key,
  activity,
}: {
  titan: Titan
  key: string
  activity?: 'working'
}) => {
  const { state } = app.home().scopes[titan.id]!
  const card = Object.values(state.cards).find(card => card.key === key)!

  return observedStatus({
    card: {
      ...card,
      ...(activity ? { sessionActivity: activity } : {}),
    },
    state: {
      ...state,
      eventIds: {},
    },
  })
}

test(
  'the tries on an account that stays out grow apart up to an hour, and the card says it waits until a try is answered',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await runTitanOnCodex({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'stays-out',
    })
    const sessions = () => app.claude.sessions.filter(({ cwd }) => cwd === folder)
    const tries = refuseTries({
      claude: app.claude,
      titanId: titan.id,
    })
    const due = [
      '01:05',
      '01:15',
      '01:35',
      '02:15',
      '03:15',
      '04:15',
    ]

    for (const [
      index,
      time,
    ] of due.entries()) {
      const at = `2026-12-24T${time}:00Z`
      await minutesLater({
        titan,
        clock,
        at: new Date(Date.parse(at) - 60_000).toISOString(),
      })
      expect(
        quietTryDue({ account: 'claude:test' }),
        `a try before ${time}`,
      ).toBe(false)
      await minutesLater({
        titan,
        clock,
        at,
      })
      await until({
        what: `the try at ${time} to be refused`,
        check: () => tries.times.length > index && sessions().every(session => session.closed),
      })
    }

    expect(tries.times).toEqual(due)
    expect(
      cardStatusOf({
        titan,
        key: 'stays-out',
        activity: 'working',
      }).kind,
      'a refused turn that has not closed yet is no work',
    ).toBe('paused')

    tries.stop()
    const answered = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(TRY_MESSAGE_MARK),
      hold: true,
    })
    onTestFinished(answered.release)
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T05:15:00Z',
    })
    const status = () => cardStatusOf({
      titan,
      key: 'stays-out',
    })
    await until({
      what: 'the new held try to reach the worker and the page',
      check: () => {
        const trying = sessions().find(session => !session.closed)
        const tookTry = trying?.received.some(text => text.includes(TRY_MESSAGE_MARK))
        const card = Object.values(app.home().scopes[titan.id]!.state.cards)
          .find(card => card.key === 'stays-out')

        return tookTry && card?.sessionActivity === 'working'
      },
    })
    expect(status()).toMatchObject({
      kind: 'paused',
      text: 'waiting',
    })
    expect(status().details).toMatch(/trying it now$/)
    answered.release()
    await until({
      what: 'the answer to end the wait on the card',
      check: () => status().kind !== 'paused' && waits()['claude:test'] === undefined,
    })
  },
)

test(
  'a card somebody writes to while its account is out says it waits until the account answers',
  async () => {
    const titan = await app.titan()
    await runTitanOnCodex({ titan })
    const { worker } = await startWorker({
      titan,
      key: 'written-to-while-out',
    })
    await until({
      what: 'its first turn to finish',
      check: () => worker.answered === 1,
    })
    await stoppedByLimit({
      titan,
      key: 'uses-it-up',
    })
    const answered = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Look at the totals again'),
      hold: true,
    })
    onTestFinished(answered.release)
    await sendTo({
      titan,
      key: 'written-to-while-out',
      account: 'claude:test',
      text: 'Look at the totals again',
    })
    const status = () => cardStatusOf({
      titan,
      key: 'written-to-while-out',
    })
    await until({
      what: 'the page to hear that the turn runs',
      check: () => Object.values(app.home().scopes[titan.id]!.state.cards)
        .find(card => card.key === 'written-to-while-out')?.sessionActivity === 'working',
    })
    expect(status()).toMatchObject({
      kind: 'paused',
      text: 'waiting',
    })
    answered.release()
    await until({
      what: 'the answer to end the wait on the card',
      check: () => status().kind !== 'paused',
    })
  },
)

test(
  'what the owner writes while an account is out goes to the agent at once, and a refused message is tried again without being lost or doubled',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await sendRefused({
      titan,
      text: 'Written while the account is out',
    })
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:06:00Z',
    })
    await until({
      what: 'the refused message to be received at the quiet try',
      check: () => (loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
        .find(message => message.text === 'Written while the account is out')?.received,
    })
    await titanSettled({ titan })
    const { folder } = await stoppedByLimit({
      titan,
      key: 'out-again',
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Written after the limit ended early',
      ],
    })
    await until({
      what: 'the message to reach Titan without a wait',
      check: () => heard({
        titan,
        texts: ['Written after the limit ended early'],
      }).length > 0,
    })
    await until({
      what: 'the answer to end the wait and the stopped worker to go on',
      check: () => waits()['claude:test'] === undefined && taken({
        titan: titan.id,
        folder,
      }).length === 1,
    })
    expect(heard({
      titan,
      texts: [
        'Written while the account is out',
        'Written after the limit ended early',
      ],
    })).toEqual([
      'Written while the account is out',
      'Written after the limit ended early',
    ])
  },
)

test(
  'of twelve waiting cards one is tried at a time, and once it goes through the others follow one after another',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    await runTitanOnCodex({ titan })
    const keys = Array.from(
      { length: 12 },
      (
        _,
        index,
      ) => `waiting-${index}`,
    )
    const folders: string[] = []

    for (const key of keys) {
      folders.push((await stoppedByLimit({
        titan,
        key,
      })).folder)
    }

    const onCards = () => app.claude.sessions.filter(session => folders.includes(session.cwd))
    const tries = () => onCards().flatMap(session => session.received)
      .filter(text => text.includes('continue the work that was stopped')).length
    const awake = () => folders.filter(folder => taken({
      titan: titan.id,
      folder,
    }).length > 0).length
    const stillOut = refuse({
      titan,
      text: 'continue the work that was stopped',
      repeat: true,
    })
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:06:00Z',
    })
    await until({
      what: 'one card to be tried and refused',
      check: () => tries() === 1 && onCards().every(session => session.closed),
    })
    expect(awake()).toBe(0)
    stillOut.stop()
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:18:00Z',
    })
    await until({
      what: 'the next try to go through',
      check: () => awake() > 0,
    })
    expect(tries()).toBe(2)
    expect(awake()).toBe(1)

    for (let count = 2; count <= folders.length; count++) {
      await until({
        what: `${count} cards to go on`,
        check: () => awake() >= count,
      })
      expect(awake()).toBe(count)
    }
  },
)

test(
  'after a limit the message somebody waits for goes first, then the task whose Titan has no other account, then the rest',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const single = await app.titan()
    limitAccounts({
      accounts: [
        'claude:test',
        'codex:test',
      ],
    })
    onTestFinished(() => limitAccounts({}))
    editSettings({
      change: ({ document }) => {
        document.titans[single.id]!.accounts = ['claude:test']
      },
    })
    await runTitanOnCodex({ titan })
    const folders = new Map<string, string>()

    for (const [
      key,
      owner,
    ] of [
        [
          'rest-one',
          titan,
        ],
        [
          'rest-two',
          titan,
        ],
        [
          'only-account',
          single,
        ],
        [
          'written-to',
          titan,
        ],
      ] as const) {
      folders.set(
        key,
        (await stoppedByLimit({
          titan: owner,
          key,
        })).folder,
      )
    }

    await sendCardRefused({
      titan,
      key: 'written-to',
      text: 'What the owner waits for',
    })
    const order: string[] = []
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:06:00Z',
    })
    await until({
      what: 'every card to go on',
      check: () => {
        for (const [
          key,
          folder,
        ] of folders) {
          const awake = [
            titan,
            single,
          ].some(({ id }) => taken({
            titan: id,
            folder,
          }).length > 0)

          if (awake && !order.includes(key)) {
            order.push(key)
          }
        }

        return order.length === folders.size
      },
    })
    expect(order).toEqual([
      'written-to',
      'only-account',
      'rest-one',
      'rest-two',
    ])
  },
)

test(
  'work the owner stopped and resumed while the account was out goes on once the limit ends, every worker of it',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const other = await app.titan()
    await runTitanOnCodex({ titan })
    await runTitanOnCodex({ titan: other })
    const folders: string[] = []

    for (const key of [
      'stopped-one',
      'stopped-two',
    ]) {
      const held = app.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(`Brief for ${key}`),
        hold: true,
      })
      onTestFinished(() => held.release())
      folders.push((await startWorker({
        titan,
        key,
      })).folder)
    }

    await titan.owner({ args: ['pause'] })
    await stoppedByLimit({
      titan: other,
      key: 'spends-the-account',
    })
    refuse({
      titan,
      text: 'continue the work that was stopped',
    })
    await titan.owner({ args: ['resume'] })
    const foldersTakingASecondInput = () => folders.filter(folder => taken({
      titan: titan.id,
      folder,
    }).length > 1)
    await until({
      what: 'both workers to wait for the account after the refused try',
      check: () => {
        const { cards } = loadTitan({ titanId: titan.id }).state
        const waiting = Object.values(cards).filter(card => card.interruptedWork?.id.startsWith('quota:'))

        return waiting.length === folders.length
      },
    })
    expect(foldersTakingASecondInput()).toEqual([])
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:06:00Z',
    })
    await until({
      what: 'both workers to go on',
      check: () => foldersTakingASecondInput().length === folders.length,
    })
  },
)

test(
  'a worker\'s report wakes Titan on the agent the owner switched to while the old account is out',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    await send({
      titan,
      text: 'Work on the first account',
    })
    await titanSettled({ titan })
    const { worker } = await startWorker({
      titan,
      key: 'reports-after-switch',
      harness: 'codex',
    })
    await until({
      what: 'the worker to finish its launch turns',
      check: () => worker.answered === worker.received.length,
    })
    await stoppedByLimit({
      titan: other,
      key: 'uses-up-the-first',
    })
    await runTitanOnCodex({ titan })
    await workerLine({
      titan,
      key: 'reports-after-switch',
      line: 'done: The export is written',
    })
    await until({
      what: 'the report to reach Titan on the other agent',
      check: () => app.codex.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR === 'titan'
        && session.received.some(text => text.includes('The export is written'))),
    })
    expect(waits()['claude:test']).toBeDefined()
  },
)

test(
  'a worker its limit stopped is saved as ended, because its account ran out',
  async () => {
    const titan = await app.titan()
    await stoppedByLimit({
      titan,
      key: 'cut-by-limit',
    })
    const { id } = await titan.task({ key: 'cut-by-limit' })
    const lastState = () => readFileSync(
      join(
        taskFolder({ task: id }),
        'task.log',
      ),
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as { t?: string })
      .findLast(line => line.t === 'state')

    await expect.poll(lastState).toMatchObject({
      from: 'running',
      to: 'ended',
      why: 'account out',
    })
  },
)

const GO_ON = 'continue the work that was stopped'

const cardOf = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => Object.values(loadTitan({ titanId: titan.id }).state.cards).find(card => card.key === key)!

const badgeReason = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => cardStatus({
  card: cardOf({
    titan,
    key,
  }),
}).reason

const endedNormally = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const card = cardOf({
    titan,
    key,
  })

  return card.sessionActivity === 'finished' && !card.stopCause
}

const newestSession = ({ folder }: { folder: string }) =>
  app.codex.sessions.findLast(session => session.cwd === folder)!

test.each<{
  cut: string
  goOn({
    titan,
    clock,
    key,
    folder,
  }: {
    titan: Titan
    clock: ReturnType<typeof useFakeClock>
    key: string
    folder: string
  }): Promise<void>
}>([
  {
    cut: 'nothing else',
    goOn: async () => {},
  },
  {
    cut: 'a crash',
    goOn: async ({
      titan,
      key,
      folder,
    }) => {
      await newestSession({ folder }).die!({ code: 1 })
      await until({
        what: 'the card to show that its worker stopped',
        check: () => cardOf({
          titan,
          key,
        }).sessionActivity !== 'working',
      })
      await titan.owner({
        args: [
          'task',
          'send',
          key,
          '--harness',
          'codex',
          '--text',
          'Go on after the crash',
        ],
      })
    },
  },
  {
    cut: 'a restart',
    goOn: async ({
      titan,
      clock,
    }) => {
      await app.restart({ restored: titan })
      await minutesLater({
        titan,
        clock,
        at: '2026-12-24T01:24:00Z',
      })
    },
  },
])(
  'a card that one limit stopped twice, and then $cut, no longer says that the account ran out once a turn ends normally',
  async ({ goOn }) => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const titan = await app.titan()
    const key = 'stopped-twice'
    const out = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(`Brief for ${key}`) || text.includes(GO_ON),
      repeat: true,
      codexTurnError: 'You have hit your usage limit',
      codexErrorInfo: 'usageLimitExceeded',
    })
    onTestFinished(() => out.stop())
    const { folder } = await startWorker({
      titan,
      key,
      harness: 'codex',
    })
    const tries = () => received({
      harness: 'codex',
      folder,
    }).filter(text => text.includes(GO_ON)).length
    const stopped = () => badgeReason({
      titan,
      key,
    }) === 'the account ran out' && newestSession({ folder }).closed
    await until({
      what: 'the limit to stop the worker',
      check: stopped,
    })
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:06:00Z',
    })
    await until({
      what: 'the same limit to stop it again at the next try',
      check: () => tries() === 1 && stopped(),
    })

    out.stop()
    const taken = app.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(GO_ON),
      hold: true,
    })
    onTestFinished(() => taken.release())
    await minutesLater({
      titan,
      clock,
      at: '2026-12-24T01:18:00Z',
    })
    await until({
      what: 'the account to take the work',
      check: () => tries() === 2,
    })
    await goOn({
      titan,
      clock,
      key,
      folder,
    })
    taken.release()
    await until({
      what: 'a turn to end normally',
      check: () => endedNormally({
        titan,
        key,
      }),
    })
    await expect.poll(() => badgeReason({
      titan,
      key,
    })).toBeUndefined()
  },
)

test(
  'a worker that goes on on another account and fails there says that its turn failed, not that the account ran out',
  async () => {
    const titan = await app.titan()
    const key = 'fails-elsewhere'
    addSecondAccount({ titan })
    await stoppedByLimit({
      titan,
      key,
    })
    app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue the work of the previous session'),
      claudeTurnError: 'API Error: 529 Overloaded',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        key,
        '--harness',
        'claude',
        '--account',
        SECOND_ACCOUNT,
      ],
    })
    await expect.poll(() => badgeReason({
      titan,
      key,
    })).toBe('API Error: 529 Overloaded')
  },
)

test(
  'a card an older version left marked by a limit, although its worker went on, loses the mark at the next start and its worker hears nothing',
  async () => {
    const titan = await app.titan()
    const key = 'marked-before'
    addSecondAccount({ titan })
    const {
      worker,
      folder,
    } = await stoppedByLimit({
      titan,
      key,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        key,
        '--harness',
        'claude',
        '--account',
        SECOND_ACCOUNT,
      ],
    })
    await until({
      what: 'the work to be done on the second account',
      check: () => endedNormally({
        titan,
        key,
      }) && !cardOf({
        titan,
        key,
      }).interruptedWork,
    })
    const task = taskFolder({
      task: cardOf({
        titan,
        key,
      }).id,
    })
    const log = join(
      task,
      'task.log',
    )

    await app.restart({
      restored: titan,
      whileStopped: () => {
        const lines = readFileSync(
          log,
          'utf8',
        ).split('\n')
        const takenUp = lines.findLastIndex(line => line.includes('"task.pause-resumed"'))
        const {
          change,
          ...line
        } = JSON.parse(lines[takenUp]!) as { change: { path: string[] }[] }
        lines[takenUp] = JSON.stringify({
          ...line,
          change: change.filter(({ path }) => !path.includes('interruptedWork')),
        })
        writeFileSync(
          log,
          lines.join('\n'),
        )
        rmSync(join(
          task,
          'state.json',
        ))
      },
    })
    await expect.poll(() => cardOf({
      titan,
      key,
    }).interruptedWork).toBeUndefined()
    await sendTo({
      titan,
      key,
      account: SECOND_ACCOUNT,
      text: 'Sent after the restart',
    })
    const heard = () => nextSessions({
      folder,
      worker,
    }).flatMap(session => session.received)
    await until({
      what: 'the next message to reach the worker',
      check: () => heard().some(text => text.includes('Sent after the restart')),
    })
    expect(heard()).toHaveLength(2)
  },
)
