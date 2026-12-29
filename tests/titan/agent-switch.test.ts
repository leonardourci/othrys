// Runs for: apps/server/titan, apps/server/accounts, apps/server/workers, apps/server/messages, apps/server/agents/live-settings.ts, apps/server/connection/commands
// Holds: the agent, account, model and effort picked for a Titan or a worker are what runs, also outside the Titan's accounts, and a pick that cannot run is refused where it was made.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { agentCli, startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

const OUTSIDE = 'claude:outside'
const EMPTY_UNTIL = Date.parse('2099-01-01T21:00:00Z') / 1000

let app: Othrys
let titan: Titan
let outsideLogin: string

beforeAll(async () => {
  app = await startOthrys()
})

beforeEach(async () => {
  titan = await app.titan()
  outsideLogin = join(
    process.env.TMPDIR!,
    'othrys-run',
    'claude-outside',
  )
  mkdirSync(
    outsideLogin,
    { recursive: true },
  )
  editSettings({
    change: ({ document }) => {
      document.accounts[OUTSIDE] = {
        provider: 'claude',
        folder: outsideLogin,
      }
      document.titans[titan.id]!.accounts = [
        'claude:test',
        'codex:test',
      ]
    },
  })
})

const pickOnPage = async ({ agent }: { agent: Record<string, string> }) => {
  const page = await titan.page()
  const answer = await page.send({
    name: 'titan-agent',
    args: [JSON.stringify(agent)],
  })
  page.close()

  return answer
}

const agentNow = async ({ of = titan }: { of?: Titan } = {}) => (await of.owner({
  args: [
    'titan',
    'agent',
  ],
})).agent

const cardOf = async ({ key }: { key: string }) => {
  const { id } = await titan.task({ key })

  return loadTitan({ titanId: titan.id }).state.cards[id]!
}

const heardBy = ({
  sessions,
  text,
}: {
  sessions: AgentSession[]
  text: string
}) => sessions.find(session => session.received.some(received => received.includes(text)))

const refuseWork = ({
  text,
  account = 'five_hour',
}: {
  text: string
  account?: 'five_hour' | 'seven_day'
}) => {
  const refusal = app.claude.plan({
    titan: titan.id,
    match: ({ text: heard }) => heard.includes(text),
    hold: true,
    quota: {
      status: 'rejected',
      rateLimitType: account,
      resetsAt: EMPTY_UNTIL,
    },
  })
  onTestFinished(() => refusal.stop())
}

test(
  'an account the owner picks for a Titan runs at once, also outside its accounts, and takes the message that waits for the empty one',
  async () => {
    refuseWork({ text: 'Waits for an empty account' })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Waits for an empty account',
      ],
    })
    await until({
      what: 'the old account to refuse the message',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.some(message => message.text === 'Waits for an empty account' && message.quotaWaiting),
    })

    const answer = await pickOnPage({
      agent: {
        harness: 'claude',
        account: OUTSIDE,
        model: 'sonnet',
      },
    })
    expect(answer.type).toBe('receipt')
    const picked = await until({
      what: 'the picked account to take the waiting message',
      check: () => heardBy({
        sessions: app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id
          && session.env.CLAUDE_CONFIG_DIR === outsideLogin),
        text: 'Waits for an empty account',
      }),
    })
    expect(picked.model).toBe('sonnet')
    expect(await agentNow()).toMatchObject({
      account: OUTSIDE,
      model: 'sonnet',
    })
    expect((await titan.chat({ text: 'Stay there' })).env.CLAUDE_CONFIG_DIR).toBe(outsideLogin)
  },
)

test(
  'a pick that cannot run is answered as not saved, so the page goes back to what runs and says why',
  async () => {
    const answer = await pickOnPage({
      agent: {
        harness: 'claude',
        account: 'claude:gone',
      },
    })
    expect(answer).toMatchObject({
      type: 'error',
      saved: false,
      error: expect.stringContaining('claude:gone'),
    })
    expect((await agentNow()).account).toBe('claude:test')
  },
)

test(
  'the owner’s words in one Titan’s chat let that Titan move another one, and nothing less does',
  async () => {
    const other = await app.titan()
    const words = 'move the other one to codex'
    const session = await titan.chat({ text: `Please ${words}, thanks` })
    const { id: message } = loadTitan({ titanId: titan.id }).state.titanMessages!
      .find(({ text }) => text.includes(words))!
    const move = ({
      ask,
      quoted = message,
    }: {
      ask: string
      quoted?: string
    }) => agentCli({
      titan: other,
      session,
      args: [
        'titan',
        'agent',
        '--account',
        'codex:test',
        '--ask',
        ask,
        '--message',
        quoted,
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--actor',
        'agent:helper-tool',
        '--text',
        `An agent says ${words}`,
      ],
    })
    const fromAgent = loadTitan({ titanId: titan.id }).state.titanMessages!
      .find(({ actor }) => actor === 'agent:helper-tool')!

    expect((await move({ ask: 'move it to anything you like' })).output.code).toBe('ASK_SOURCE_MISMATCH')
    expect((await move({
      ask: words,
      quoted: 'evt_none',
    })).output.code).toBe('ASK_SOURCE_MISMATCH')
    expect((await move({
      ask: words,
      quoted: fromAgent.id,
    })).status).not.toBe(0)
    expect((await agentNow({ of: other })).account).toBe('claude:test')

    expect((await move({ ask: words })).output).toMatchObject({
      agent: {
        harness: 'codex',
        account: 'codex:test',
      },
      ask: {
        text: words,
        message,
      },
    })
    expect((await other.chat({ text: 'Which agent is this' })).env.CODEX_HOME).toBeDefined()
  },
)

test(
  'moving only a worker’s account keeps its model and effort, and a model picked while its turn runs stays with the effort',
  async () => {
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'keeps-agent' })
    const send = ({
      text,
      flags,
    }: {
      text: string
      flags: string[]
    }) => titan.owner({
      args: [
        'send',
        '--task',
        'keeps-agent',
        ...flags,
        '--text',
        text,
      ],
    })
    await send({
      text: 'Think harder',
      flags: [
        '--model',
        'opus',
        '--effort',
        'high',
      ],
    })
    await until({
      what: 'the worker to take its new model',
      check: () => worker.received.some(text => text.includes('Think harder')),
    })
    expect((await cardOf({ key: 'keeps-agent' })).settings).toMatchObject({
      model: 'opus',
      effort: 'high',
    })

    await send({
      text: 'Go on elsewhere',
      flags: [
        '--account',
        OUTSIDE,
      ],
    })
    const moved = await until({
      what: 'the other account to take the worker',
      check: () => heardBy({
        sessions: app.claude.sessions.filter(session => session.cwd === folder
          && session.env.CLAUDE_CONFIG_DIR === outsideLogin),
        text: 'Go on elsewhere',
      }),
    })
    expect(moved.model).toBe('opus')
    expect((await cardOf({ key: 'keeps-agent' })).settings).toMatchObject({
      model: 'opus',
      effort: 'high',
    })

    const running = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Take your time'),
      hold: true,
    })
    onTestFinished(() => running.release())
    await send({
      text: 'Take your time',
      flags: [],
    })
    await until({
      what: 'the moved worker to be at work',
      check: () => moved.received.some(text => text.includes('Take your time')),
    })
    await send({
      text: 'Now with the small one',
      flags: [
        '--model',
        'sonnet',
      ],
    })
    await until({
      what: 'the running worker to take the smaller model',
      check: () => moved.received.some(text => text.includes('Now with the small one')),
    })
    expect(moved.model).toBe('sonnet')
    expect((await cardOf({ key: 'keeps-agent' })).settings).toMatchObject({
      model: 'sonnet',
      effort: 'high',
    })
  },
)

test(
  'the newest pick for a worker also takes the messages that still wait for the agent before it',
  async () => {
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'newest-pick' })
    const running = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep working'),
      hold: true,
    })
    onTestFinished(() => running.release())
    const send = ({
      text,
      agent,
      extra = [],
    }: {
      text: string
      agent: string[]
      extra?: string[]
    }) => titan.owner({
      args: [
        'task',
        'send',
        'newest-pick',
        ...agent,
        ...extra,
        '--text',
        text,
      ],
    })
    const onClaude = [
      '--harness',
      'claude',
      '--account',
      'claude:test',
    ]
    await send({
      text: 'Keep working',
      agent: onClaude,
    })
    await until({
      what: 'the worker to be at work',
      check: () => worker.received.some(text => text.includes('Keep working')),
    })
    await send({
      text: 'Afterwards tidy up',
      agent: onClaude,
      extra: ['--queue'],
    })
    await send({
      text: 'Continue as Codex',
      agent: [
        '--harness',
        'codex',
        '--account',
        'codex:test',
      ],
    })

    for (const text of [
      'Continue as Codex',
      'Afterwards tidy up',
    ]) {
      await until({
        what: `Codex to hear "${text}"`,
        check: () => heardBy({
          sessions: app.codex.sessions.filter(session => session.cwd === folder),
          text,
        }),
      })
      expect(worker.received.some(received => received.includes(text))).toBe(false)
    }
  },
)

test(
  'an agent moves a worker outside the Titan’s accounts only with --once',
  async () => {
    const session = await titan.chat({ text: 'Look after the reports' })
    const { folder } = await titan.startTask({ key: 'one-move' })
    const move = ({ flags = [] }: { flags?: string[] } = {}) => agentCli({
      titan,
      session,
      args: [
        'send',
        '--task',
        'one-move',
        '--account',
        OUTSIDE,
        ...flags,
        '--text',
        'Go on over there',
      ],
    })
    const refused = await move()
    expect(refused.output.code).toBe('ACCOUNT_NOT_ALLOWED')
    expect(JSON.stringify(refused.output.help)).toContain('--once')

    expect((await move({ flags: ['--once'] })).status).toBe(0)
    await until({
      what: 'the account outside the list to take the worker',
      check: () => heardBy({
        sessions: app.claude.sessions.filter(found => found.cwd === folder
          && found.env.CLAUDE_CONFIG_DIR === outsideLogin),
        text: 'Go on over there',
      }),
    })
  },
)

test(
  'a worker whose account was taken away keeps its model and effort on the account that is left',
  async () => {
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'account-taken' })
    const send = ({
      text,
      flags = [],
    }: {
      text: string
      flags?: string[]
    }) => titan.owner({
      args: [
        'send',
        '--task',
        'account-taken',
        ...flags,
        '--text',
        text,
      ],
    })
    await send({
      text: 'Use the big one',
      flags: [
        '--model',
        'opus',
        '--effort',
        'high',
      ],
    })
    await until({
      what: 'the worker to finish on its new model',
      check: async () => worker.received.some(text => text.includes('Use the big one'))
        && worker.answered === worker.received.length
        && (await cardOf({ key: 'account-taken' })).sessionActivity === 'finished',
    })
    editSettings({
      change: ({ document }) => {
        document.titans[titan.id]!.accounts = [OUTSIDE]
      },
    })
    await send({ text: 'Carry on, please' })
    const next = await until({
      what: 'the account that is left to take the worker',
      check: () => heardBy({
        sessions: app.claude.sessions.filter(session => session.cwd === folder
          && session.env.CLAUDE_CONFIG_DIR === outsideLogin),
        text: 'Carry on, please',
      }),
    })
    expect(next.model).toBe('opus')
    expect((await cardOf({ key: 'account-taken' })).settings).toMatchObject({
      model: 'opus',
      effort: 'high',
    })
  },
)
