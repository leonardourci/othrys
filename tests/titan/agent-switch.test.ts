// Runs for: apps/server/titan, apps/server/accounts, apps/server/workers, apps/server/messages, apps/server/agents/live-settings.ts, apps/server/connection/commands
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { agentCli, startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { taskStateText } from '../setup/task-folder.ts'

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

const refuseWork = ({ text }: { text: string }) => {
  const refusal = app.claude.plan({
    titan: titan.id,
    match: ({ text: heard }) => heard.includes(text),
    hold: true,
    quota: {
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: EMPTY_UNTIL,
    },
  })
  onTestFinished(() => refusal.stop())

  return refusal
}

const onOutside = ({ folder }: { folder: string }) => app.claude.sessions
  .filter(session => session.cwd === folder && session.env.CLAUDE_CONFIG_DIR === outsideLogin)

const setAccounts = ({ accounts }: { accounts: string[] }) => editSettings({
  change: ({ document }) => {
    document.titans[titan.id]!.accounts = accounts
  },
})

const sendToWorker = ({
  key,
  text,
  flags = [],
}: {
  key: string
  text: string
  flags?: string[]
}) => titan.owner({
  args: [
    'send',
    '--task',
    key,
    ...flags,
    '--text',
    text,
  ],
})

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
  'each change of model, effort or account is one chat line with the account, full model name and effort of both sides',
  async () => {
    const page = await titan.page()
    expect((await page.send({
      name: 'models',
      args: ['claude'],
    })).type).toBe('receipt')
    page.close()

    for (const agent of [
      {
        account: 'claude:test',
        model: 'sonnet',
        effort: 'medium',
      },
      {
        account: 'claude:test',
        model: 'opus',
        effort: 'xhigh',
      },
      {
        account: 'claude:test',
        model: 'opus',
        effort: 'low',
      },
      {
        account: OUTSIDE,
        model: 'opus',
        effort: 'low',
      },
    ]) {
      expect((await pickOnPage({
        agent: {
          harness: 'claude',
          ...agent,
        },
      })).type).toBe('receipt')
      await titan.chat({ text: `Go on with ${agent.model} at ${agent.effort} on ${agent.account}` })
    }

    const lines = await until({
      what: 'a line for each change',
      check: () => {
        const found = (loadTitan({ titanId: titan.id }).state.titanMessages ?? [])
          .filter(message => message.kind === 'divider' && message.text.includes(' → '))
          .map(message => message.text)

        return found.length >= 3 && found
      },
    })
    expect(lines).toEqual([
      'claude:test · Claude Sonnet 5.5 · medium → claude:test · Claude Opus 5.5 · xhigh',
      'claude:test · Claude Opus 5.5 · xhigh → claude:test · Claude Opus 5.5 · low',
      `claude:test · Claude Opus 5.5 · low → ${OUTSIDE} · Claude Opus 5.5 · low`,
    ])
    expect((await titan.owner({
      args: [
        'titan',
        'agent',
      ],
    })).runs).toBe(`${OUTSIDE} · Claude Opus 5.5 · low`)
  },
)

test(
  'the state file and `othrys card` of a worker started on an alias name the version that alias ran',
  async () => {
    const page = await titan.page()
    await page.send({
      name: 'models',
      args: ['claude'],
    })
    page.close()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Named model',
        '--key',
        'named-model',
        '--folder',
        titan.folder({ name: 'named-model' }),
        '--brief',
        'Say which model you are',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'named-model',
        '--harness',
        'claude',
        '--model',
        'opus',
        '--effort',
        'high',
      ],
    })
    const { id } = await titan.task({ key: 'named-model' })
    await until({
      what: 'the state file to name the model',
      check: () => taskStateText({ task: id }).includes('agent: Claude Opus 5.5, effort high, account claude:test'),
    })
    expect((await cardOf({ key: 'named-model' })).launch?.record?.model).toBe('claude-opus-5-5')
    const { card: shown } = await titan.owner({
      args: [
        'card',
        'named-model',
      ],
    })
    expect(shown.settings).toMatchObject({ model: 'Claude Opus 5.5' })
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
        '--about',
        'update',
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

test(
  'a worker’s pick outside the list stays with its message when that account refuses it',
  async () => {
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'refused-there' })
    const refusal = refuseWork({ text: 'First on the new account' })
    await sendToWorker({
      key: 'refused-there',
      text: 'First on the new account',
      flags: [
        '--account',
        OUTSIDE,
      ],
    })
    await until({
      what: 'the picked account to refuse the message',
      check: async () => loadTitan({ titanId: titan.id }).state.accountWaits?.[OUTSIDE]
        && (await cardOf({ key: 'refused-there' })).sessionActivity !== 'working',
    })
    refusal.stop()
    await sendToWorker({
      key: 'refused-there',
      text: 'Try there again',
    })
    await until({
      what: 'the picked account to take the refused message a second time',
      check: () => onOutside({ folder }).flatMap(session => session.received)
        .filter(text => text.includes('First on the new account')).length === 2,
    })
    expect((await cardOf({ key: 'refused-there' })).agent?.account).toBe(OUTSIDE)
    expect(app.claude.sessions.filter(session => session.cwd === folder
      && session !== worker && session.env.CLAUDE_CONFIG_DIR !== outsideLogin)).toEqual([])
  },
)

test(
  'an account taken off the list never cuts the running turn, which also takes what the owner writes meanwhile',
  async () => {
    const {
      folder,
      worker,
    } = await titan.startTask({ key: 'mid-turn' })
    const running = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Take your time'),
      hold: true,
    })
    onTestFinished(() => running.release())
    await sendToWorker({
      key: 'mid-turn',
      text: 'Take your time',
    })
    await until({
      what: 'the worker to be at work',
      check: async () => (await cardOf({ key: 'mid-turn' })).sessionActivity === 'working'
        && worker.received.some(text => text.includes('Take your time')),
    })
    setAccounts({ accounts: [OUTSIDE] })
    await titan.owner({
      args: [
        'task',
        'send',
        'mid-turn',
        '--harness',
        'claude',
        '--account',
        'claude:test',
        '--text',
        'This belongs to it',
      ],
    })
    await until({
      what: 'the message to be handed to the session at work',
      check: async () => (await cardOf({ key: 'mid-turn' })).replies
        ?.some(reply => reply.text === 'This belongs to it' && reply.worker?.session),
    })
    running.release()
    await until({
      what: 'the session at work to take the message',
      check: () => worker.received.some(text => text.includes('This belongs to it')),
    })
    expect(onOutside({ folder })).toEqual([])
  },
)

test(
  'work that was stopped goes on with an account that is left when its own was taken off meanwhile',
  async () => {
    const { folder } = await titan.startTask({ key: 'stopped-work' })
    const running = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Half of it'),
      hold: true,
    })
    onTestFinished(() => running.release())
    await sendToWorker({
      key: 'stopped-work',
      text: 'Half of it',
    })
    await until({
      what: 'the worker to be at work',
      check: async () => (await cardOf({ key: 'stopped-work' })).sessionActivity === 'working',
    })
    await titan.owner({
      args: [
        'pause',
        '--task',
        'stopped-work',
      ],
    })
    setAccounts({ accounts: [OUTSIDE] })
    await titan.owner({
      args: [
        'resume',
        '--task',
        'stopped-work',
      ],
    })
    await until({
      what: 'the account that is left to go on with the work',
      check: () => heardBy({
        sessions: onOutside({ folder }),
        text: 'continue the work that was stopped',
      }),
    })
  },
)

test(
  'a worker moves to another account also when its folder belongs to another Titan by now',
  async () => {
    const other = await app.titan()
    const { folder } = await titan.startTask({ key: 'folder-moved' })
    editSettings({
      change: ({ document }) => {
        document.titans[other.id]!.folders = [folder]
      },
    })
    await sendToWorker({
      key: 'folder-moved',
      text: 'Go on over there',
      flags: [
        '--account',
        'codex:test',
      ],
    })
    await until({
      what: 'the picked account to take the worker in its folder',
      check: () => heardBy({
        sessions: app.codex.sessions.filter(session => session.cwd === folder),
        text: 'Go on over there',
      }),
    })
  },
)
