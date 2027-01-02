// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys
let stallPolls = 0

beforeAll(async () => {
  othrys = await startOthrys({
    idleDelay: 100,
    stallCheckDelay: 250,
    stallNow: () => {
      stallPolls++

      return Date.now()
    },
  })
})

const observeStallPolls = async () => {
  const started = stallPolls
  await until({
    what: 'the stall clock to advance through two polls',
    check: () => stallPolls >= started + 2,
  })
}

const titanSessions = ({ titan }: { titan: Titan }) => othrys.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')

const hiddenTitans = async ({ titan }: { titan: Titan }) => (await titan.owner({
  args: [
    'settings',
    'show',
  ],
})).settings.hiddenTitans

const hide = ({
  titan,
  ids,
}: {
  titan: Titan
  ids: string[]
}) => titan.owner({
  args: [
    'settings',
    'set',
    '--json',
    JSON.stringify({ hiddenTitans: ids }),
  ],
})

test(
  'an idle worker closes after the idle delay while Titan keeps its session between turns',
  async () => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Plan the week.' })
    await until({
      what: 'Titan\'s turn to finish',
      check: () => main.answered === 1,
    })
    const { worker } = await titan.startTask({ key: 'idle' })

    await until({
      what: 'the idle worker to close',
      check: () => worker.closed,
    })
    expect(main.closed).toBe(false)
    await expect(titan.chat({ text: 'What is next?' })).resolves.toBe(main)
  },
)

const codexHears = async ({
  titan,
  key,
  text,
}: {
  titan: Titan
  key: string
  text: string
}) => {
  await titan.owner({
    args: [
      'send',
      '--task',
      (await titan.task({ key })).id,
      '--text',
      text,
    ],
  })

  return await until({
    what: `Codex to hear "${text}"`,
    check: () => othrys.codex.sessions.find(({ received }) =>
      received.some(message => message.includes(text))),
  })
}

test(
  'a Codex worker stopped during a command still closes when idle, although Codex reports the command\'s end after the turn',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'stopped-command',
      harness: 'codex',
    })
    const command = Promise.withResolvers<void>()
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Start the preview'),
      hold: true,
      commandEnds: command.promise,
    })
    const worker = await codexHears({
      titan,
      key: 'stopped-command',
      text: 'Start the preview',
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'stopped-command',
      ],
    })
    command.resolve()
    expect(await codexHears({
      titan,
      key: 'stopped-command',
      text: 'Describe the preview instead',
    })).toBe(worker)

    await until({
      what: 'the idle worker to close',
      check: () => worker.closed,
    })
  },
)

test(
  'a Codex worker closes when idle after a command that ended within its turn',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'short-command',
      harness: 'codex',
    })
    const command = Promise.withResolvers<void>()
    const held = othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Build the preview'),
      hold: true,
      commandEnds: command.promise,
    })
    const worker = await codexHears({
      titan,
      key: 'short-command',
      text: 'Build the preview',
    })
    command.resolve()
    held.release()

    await until({
      what: 'the idle worker to close',
      check: () => worker.closed,
    })
  },
)

test(
  'a Codex worker whose command goes on after the turn stays open until that command ends',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'long-command',
      harness: 'codex',
    })
    const command = Promise.withResolvers<void>()
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Leave the preview running'),
      commandEnds: command.promise,
    })
    const worker = await codexHears({
      titan,
      key: 'long-command',
      text: 'Leave the preview running',
    })
    await until({
      what: 'the turn to finish',
      check: () => worker.answered === worker.received.length,
    })
    await observeStallPolls()
    expect(worker.closed).toBe(false)

    command.resolve()
    await until({
      what: 'the worker to close after its command',
      check: () => worker.closed,
    })
  },
)

const codexWithSubAgent = async ({
  key,
  subAgent,
}: {
  key: string
  subAgent: {
    waitedFor?: boolean
    unnamed?: boolean
    commandEnds?: Promise<void>
    ends?: Promise<void>
  }
}) => {
  const titan = await othrys.titan()
  await titan.startTask({
    key,
    harness: 'codex',
  })
  const text = `Ask a sub-agent about ${key}`
  othrys.codex.plan({
    titan: titan.id,
    match: ({ text: prompt }) => prompt.includes(text),
    subAgent,
  })
  const worker = await codexHears({
    titan,
    key,
    text,
  })

  return {
    titan,
    worker,
  }
}

const anotherIdleWorkerCloses = async ({ key }: { key: string }) => {
  const { worker } = await codexWithSubAgent({
    key,
    subAgent: {},
  })
  await until({
    what: 'the later worker to close',
    check: () => worker.closed,
  })
}

test.each([
  {
    how: 'finished by itself',
    key: 'finished-agent',
    subAgent: {},
  },
  {
    how: 'was waited for',
    key: 'awaited-agent',
    subAgent: { waitedFor: true },
  },
])(
  'a Codex worker closes when idle after its sub-agent $how',
  async ({
    key,
    subAgent,
  }) => {
    const { worker } = await codexWithSubAgent({
      key,
      subAgent,
    })

    await until({
      what: 'the idle worker to close',
      check: () => worker.closed,
    })
  },
)

test(
  'a Codex worker stays open while a command of its finished sub-agent goes on',
  async () => {
    const command = Promise.withResolvers<void>()
    const { worker } = await codexWithSubAgent({
      key: 'agent-command',
      subAgent: { commandEnds: command.promise },
    })
    await until({
      what: 'the turn to finish',
      check: () => worker.answered === worker.received.length,
    })
    await anotherIdleWorkerCloses({ key: 'after-agent-command' })
    expect(worker.closed).toBe(false)

    command.resolve()
    await until({
      what: 'the worker to close after the command',
      check: () => worker.closed,
    })
  },
)

test(
  'a Codex worker stays open while its sub-agent still runs',
  async () => {
    const ends = Promise.withResolvers<void>()
    const { worker } = await codexWithSubAgent({
      key: 'running-agent',
      subAgent: { ends: ends.promise },
    })
    await until({
      what: 'the turn to finish',
      check: () => worker.answered === worker.received.length,
    })
    await anotherIdleWorkerCloses({ key: 'after-running-agent' })
    expect(worker.closed).toBe(false)

    ends.resolve()
    await until({
      what: 'the worker to close after the sub-agent',
      check: () => worker.closed,
    })
  },
)

test(
  'a Codex worker stays open after an unnamed sub-agent, and debug health says why',
  async () => {
    const {
      titan,
      worker,
    } = await codexWithSubAgent({
      key: 'unnamed-agent',
      subAgent: { unnamed: true },
    })
    await until({
      what: 'the turn to finish',
      check: () => worker.answered === worker.received.length,
    })
    await anotherIdleWorkerCloses({ key: 'after-unnamed-agent' })
    expect(worker.closed).toBe(false)

    const { id } = await titan.task({ key: 'unnamed-agent' })
    const { native } = await titan.owner({
      args: [
        'debug',
        'health',
      ],
    })
    const session = native.sessions.find(({ taskId }: { taskId: string }) => taskId === id)
    expect(session.work.background).toEqual({
      knowledge: 'unknown',
      reason: 'Codex did not identify the child agents of a collaboration call',
    })
  },
)

test(
  'a hidden Titan closes its session and hears nothing until shown, and the owner\'s message shows it',
  async () => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Watch the workers.' })
    await until({
      what: 'Titan\'s turn to finish',
      check: () => main.answered === 1,
    })
    await titan.startTask({ key: 'report' })

    await hide({
      titan,
      ids: [titan.id],
    })
    await until({
      what: 'the hidden Titan\'s session to close',
      check: () => main.closed,
    })
    await workerLine({
      titan,
      key: 'report',
      line: 'done: Report filed',
    })
    await observeStallPolls()
    expect(titanSessions({ titan }).filter(session => session.received.some(text => text.includes('done: Report filed')))).toEqual([])

    await hide({
      titan,
      ids: [],
    })
    await until({
      what: 'the shown Titan to hear the done line that waited',
      check: () => titanSessions({ titan }).some(session => session.received.some(text => text.includes('done: Report filed'))),
    })

    await hide({
      titan,
      ids: [titan.id],
    })
    await titan.chat({ text: 'Back to work.' })
    await expect(hiddenTitans({ titan })).resolves.toEqual([])
  },
)
