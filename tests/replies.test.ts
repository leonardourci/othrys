import { beforeAll, expect, test } from 'vitest'
import { agentCli, startOthrys, until, type AgentSession, type Othrys, type Titan } from './setup/othrys.ts'
import { workerLine } from './setup/worker-log.ts'
import { loadTitan } from '#core/store.ts'
import { emptyTitan } from '#core/reducer.ts'
import { nextStep } from '#workers/pending-replies.ts'
import type { Card } from '#tasks/model.ts'
import type { SteeringMessage } from '#workers/model.ts'

const PAST_GRACE_MS = 121_000

let othrys: Othrys
let clockOffsetMs = 0
let polls = 0

beforeAll(async () => {
  othrys = await startOthrys({
    stallDelay: 1000,
    stallNow: () => {
      polls++

      return Date.now() + clockOffsetMs
    },
  })
})

const observePolls = async () => {
  const started = polls
  await until({
    what: 'two more stall polls',
    check: () => polls >= started + 2,
  })
}

const passGrace = async () => {
  clockOffsetMs += PAST_GRACE_MS
  await observePolls()
}

const setUp = async ({ key }: { key: string }) => {
  clockOffsetMs = 0
  const titan = await othrys.titan()
  const main = await titan.chat({ text: 'Run the work.' })
  await until({
    what: 'the first Titan turn',
    check: () => main.answered === 1,
  })
  const { worker } = await titan.startTask({ key })

  const send = async ({
    text,
    id,
    flags = ['--needs-reply'],
  }: {
    text: string
    id: string
    flags?: string[]
  }) => {
    const sent = await agentCli({
      titan,
      session: main,
      args: [
        'send',
        '--task',
        key,
        '--text',
        text,
        '--idempotency-key',
        id,
        ...flags,
      ],
    })
    expect(sent.status).toBe(0)
  }

  return {
    titan,
    main,
    worker,
    send,
  }
}

const heard = ({
  worker,
  text,
}: {
  worker: AgentSession
  text: string
}) => worker.received.filter(message => message.includes(text)).length

const request = ({
  titan,
  key,
  id,
}: {
  titan: Titan
  key: string
  id: string
}) => {
  const card = Object.values(loadTitan({ titanId: titan.id }).state.cards)
    .find(card => card.key === key)

  return card?.steering?.find(message => message.id === id)
}

const read = ({
  titan,
  key,
  id,
}: {
  titan: Titan
  key: string
  id: string
}) => until({
  what: `${id} to be read`,
  check: () => request({
    titan,
    key,
    id,
  })?.ack,
})

test(
  'only a reply naming the request settles it; the rest get one reminder, then Titan hears once',
  async () => {
    const {
      titan,
      main,
      worker,
      send,
    } = await setUp({ key: 'asks' })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const { id: task } = await titan.task({ key: 'asks' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes('It runs in the west region'),
      reply: JSON.stringify({
        outcomes: [
          {
            task,
            audience: 'routine',
            silent: false,
            summary: 'Checked the region.',
          },
        ],
      }),
    })
    await send({
      text: 'Which port does it use?',
      id: 'ask-port',
    })
    await send({
      text: 'Which port does it use?',
      id: 'ask-port',
    })
    await send({
      text: 'Which region is it in?',
      id: 'ask-region',
    })
    await send({
      text: 'Keep the logs.',
      id: 'keep-logs',
      flags: [],
    })
    await read({
      titan,
      key: 'asks',
      id: 'ask-region',
    })
    expect(heard({
      worker,
      text: 'reply: ask-port',
    })).toBe(1)

    await workerLine({
      titan,
      key: 'asks',
      line: 'reply: ask-port',
    })
    await workerLine({
      titan,
      key: 'asks',
      line: 'reply: ask-region It runs in the west region',
    })
    await until({
      what: 'Titan to receive the answer as a pending update',
      check: () => main.received.some(text => text.split('\n')
        .some(line => line.startsWith('- record ') && line.includes('It runs in the west region'))),
    })
    await workerLine({
      titan,
      key: 'asks',
      line: 'done: Everything else checked',
    })
    expect(loadTitan({ titanId: titan.id }).state.contextNotes
      ?.some(note => note.text === 'reply: ask-port')).toBe(false)

    await passGrace()
    await until({
      what: 'one reminder for the unanswered request',
      check: () => heard({
        worker,
        text: 'Request ask-port still has no reply',
      }) === 1,
    })
    await read({
      titan,
      key: 'asks',
      id: 'chase:ask-port',
    })
    await othrys.restart()
    await passGrace()
    await until({
      what: 'Titan to hear the request went unanswered',
      check: () => loadTitan({ titanId: titan.id }).state.contextNotes
        ?.some(note => note.text.includes('unanswered: request ask-port')),
    })
    await passGrace()

    const sessions = othrys.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)
    const received = sessions.flatMap(session => session.received)
    expect(received.filter(text => text.includes('Request ask-port still has no reply'))).toHaveLength(1)
    expect(received.some(text => /Request (ask-region|keep-logs) still has no reply/.test(text))).toBe(false)
    const unanswered = loadTitan({ titanId: titan.id }).state.contextNotes
      ?.filter(note => note.text.startsWith('unanswered:'))
    expect(unanswered).toHaveLength(1)

    await workerLine({
      titan,
      key: 'asks',
      line: 'reply: ask-port It uses port 8080',
    })
    expect(request({
      titan,
      key: 'asks',
      id: 'ask-port',
    })?.awaiting?.resolved).toBeDefined()
  },
)

const workerIdle = ({ worker }: { worker: AgentSession }) => until({
  what: 'the worker\'s turn to end',
  check: () => worker.answered === worker.received.length,
})

test(
  'a restart does not give an overdue request a fresh grace',
  async () => {
    const {
      titan,
      worker,
      send,
    } = await setUp({ key: 'overdue' })
    await send({
      text: 'Which branch is it?',
      id: 'ask-branch',
    })
    await read({
      titan,
      key: 'overdue',
      id: 'ask-branch',
    })
    await workerIdle({ worker })
    const reminderHeldUntilAnswer = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Request ask-branch still has no reply'),
      hold: true,
    })

    await othrys.restart({
      whileStopped: () => {
        clockOffsetMs += PAST_GRACE_MS
      },
    })

    await until({
      what: 'the reminder on the first checks after the restart',
      check: () => request({
        titan,
        key: 'overdue',
        id: 'chase:ask-branch',
      }),
    })
    const answered = () => request({
      titan,
      key: 'overdue',
      id: 'ask-branch',
    })?.awaiting
    await workerLine({
      titan,
      key: 'overdue',
      line: 'reply: ask-branch It is main',
    })
    const first = answered()?.resolved
    await workerLine({
      titan,
      key: 'overdue',
      line: 'reply: ask-branch Still main',
    })
    reminderHeldUntilAnswer.release()
    await passGrace()

    expect(first).toBeDefined()
    expect(answered()).toMatchObject({ resolved: first })
    expect(answered()?.unanswered).toBeUndefined()
  },
)

test(
  'a later unrelated turn does not restart the request\'s grace',
  async () => {
    const {
      titan,
      worker,
      send,
    } = await setUp({ key: 'unrelated' })
    await send({
      text: 'Which flag is it?',
      id: 'ask-flag',
    })
    await read({
      titan,
      key: 'unrelated',
      id: 'ask-flag',
    })
    await workerIdle({ worker })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Tidy the notes'),
      hold: true,
    })
    await send({
      text: 'Tidy the notes.',
      id: 'tidy',
      flags: [],
    })
    await until({
      what: 'the unrelated turn to start',
      check: () => heard({
        worker,
        text: 'Tidy the notes',
      }) === 1,
    })

    clockOffsetMs += PAST_GRACE_MS

    await until({
      what: 'the reminder while the unrelated turn still runs',
      check: () => request({
        titan,
        key: 'unrelated',
        id: 'chase:ask-flag',
      }),
    })
    held.release()
  },
)

test(
  'a wait the worker declared before the request does not silence it',
  async () => {
    const {
      titan,
      worker,
      send,
    } = await setUp({ key: 'earlier-wait' })
    await workerLine({
      titan,
      key: 'earlier-wait',
      line: 'waiting: the nightly job until 200',
    })
    await send({
      text: 'Which job is it?',
      id: 'ask-job',
    })
    await read({
      titan,
      key: 'earlier-wait',
      id: 'ask-job',
    })

    await passGrace()
    await until({
      what: 'the reminder despite the earlier wait',
      check: () => heard({
        worker,
        text: 'Request ask-job still has no reply',
      }) === 1,
    })
  },
)

test(
  'a worker that says it is waiting is not reminded',
  async () => {
    const {
      titan,
      worker,
      send,
    } = await setUp({ key: 'waits' })
    await send({
      text: 'What did the build print?',
      id: 'ask-build',
    })
    await read({
      titan,
      key: 'waits',
      id: 'ask-build',
    })
    await workerLine({
      titan,
      key: 'waits',
      line: 'waiting: the build until 200',
    })

    await passGrace()
    await passGrace()

    expect(heard({
      worker,
      text: 'still has no reply',
    })).toBe(0)
  },
)

test(
  'a request that needs a reply goes only from Titan or the owner to a task',
  async () => {
    const {
      titan,
      main,
      worker,
    } = await setUp({ key: 'refusals' })
    const refused = async ({
      session,
      args,
    }: {
      session: AgentSession
      args: string[]
    }) => (await agentCli({
      titan,
      session,
      args: [
        'send',
        ...args,
        '--text',
        'Answer me',
        '--needs-reply',
      ],
    })).output.code

    expect(await refused({
      session: worker,
      args: [
        '--task',
        'refusals',
      ],
    })).toBe('VALIDATION_ERROR')
    expect(await refused({
      session: main,
      args: [],
    })).toBe('VALIDATION_ERROR')
  },
)

test(
  'a request stays owed across the worker\'s compaction and a restart, with one reminder',
  async () => {
    const {
      titan,
      worker,
      send,
    } = await setUp({ key: 'compacts' })
    await send({
      text: 'Which tables changed?',
      id: 'ask-tables',
    })
    await read({
      titan,
      key: 'compacts',
      id: 'ask-tables',
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 1000,
    })
    await titan.owner({
      args: [
        'reply',
        'compacts',
        '--text',
        '/compact',
      ],
    })
    await until({
      what: 'the worker to compact',
      check: () => worker.received.includes('/compact') && worker.answered === worker.received.length,
    })
    await othrys.restart()

    const reminded = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .filter(text => text.includes('Request ask-tables still has no reply'))
    await passGrace()
    await until({
      what: 'the reminder',
      check: () => reminded().length === 1,
    })
    await othrys.restart()

    expect(request({
      titan,
      key: 'compacts',
      id: 'ask-tables',
    })?.awaiting?.resolved).toBeUndefined()
    expect(reminded()).toHaveLength(1)
  },
)

test.each([
  {
    worker: 'whose session ended',
    activity: 'ended',
    session: 'claude:one',
    step: { turnEndedAt: '2026-12-07T00:00:01.000Z' },
  },
  {
    worker: 'the owner interrupted',
    activity: 'interrupted',
    session: 'claude:one',
    step: undefined,
  },
  {
    worker: 'that was replaced',
    activity: 'finished',
    session: 'claude:two',
    step: { unanswered: 'the worker that read it no longer holds the task' },
  },
  {
    worker: 'that was replaced before reading its reminder',
    activity: 'finished',
    session: 'claude:two',
    reminderPending: true,
    step: { unanswered: 'the worker that read it no longer holds the task' },
  },
])(
  'a request read by a worker $worker',
  ({
    activity,
    session,
    reminderPending,
    step,
  }) => {
    const asked: SteeringMessage = {
      id: 'ask',
      order: 1,
      text: 'Question',
      source: 'titan',
      at: '2026-12-07T00:00:00.000Z',
      actor: 'titan',
      attempts: [],
      awaiting: {},
      ack: {
        at: '2026-12-07T00:00:00.000Z',
        actor: 'worker:task',
        outcome: 'read',
        claim: {
          session: 'claude:one',
          generation: 1,
        },
      },
    }
    const steering = [asked]

    if (reminderPending) {
      steering.push({
        ...asked,
        id: 'chase:ask',
        awaiting: undefined,
        ack: undefined,
      })
    }

    const card = {
      id: 'task',
      createdSeq: 1,
      sessionIds: [session],
      activity,
      links: [],
      attention: [],
      agent: {
        provider: 'claude',
        sessionId: session,
      },
      steering,
    } as unknown as Card

    expect(nextStep({
      state: emptyTitan(),
      card,
      request: asked,
      turns: () => [
        {
          at: '2026-12-07T00:00:01.000Z',
          activity,
        },
      ],
    })).toEqual(step)
  },
)
