// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
// Holds: agents that something outside Othrys stops together go on by themselves with one notice in the chat, while an agent that dies alone, or agents that crash with an error, stay stopped.
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import type { AgentSession } from '../setup/agents.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const STOPPED = 'Something outside Othrys'
const HELD = 'Keep the long job running'

const sessions = () => [
  ...othrys.claude.sessions,
  ...othrys.codex.sessions,
]

const heard = ({
  id,
  text,
}: {
  id: string
  text: string
}) => sessions().filter(session => session.id === id)
  .flatMap(session => session.received)
  .filter(received => received.includes(text))

const notices = ({ titan }: { titan: Titan }) => {
  const { titanMessages = [] } = loadTitan({ titanId: titan.id }).state

  return titanMessages.filter(message => message.actor === 'othrys').map(message => message.text)
}

const busyWorker = async ({
  titan,
  key,
  harness,
}: {
  titan: Titan
  key: string
  harness: 'claude' | 'codex'
}): Promise<AgentSession> => {
  const { worker } = await titan.startTask({
    key,
    harness,
  })
  othrys[harness].plan({
    titan: titan.id,
    match: ({ text }) => text.includes(`${HELD} ${key}`),
    hold: true,
  })
  await titan.owner({
    args: [
      'reply',
      key,
      '--text',
      `${HELD} ${key}`,
    ],
  })
  await until({
    what: `${key} to start its long turn`,
    check: () => worker.received.some(text => text.includes(`${HELD} ${key}`)),
  })

  return worker
}

test(
  'agents stopped together by something outside Othrys go on by themselves, and the chat says it once',
  async () => {
    const titan = await othrys.titan()
    const claude = await busyWorker({
      titan,
      key: 'claude-job',
      harness: 'claude',
    })
    const codex = await busyWorker({
      titan,
      key: 'codex-job',
      harness: 'codex',
    })
    const { worker: idle } = await titan.startTask({ key: 'idle-job' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Plan the release'),
      hold: true,
    })
    const main = await titan.chat({ text: 'Plan the release' })
    const agents = [
      claude,
      codex,
      main,
    ]

    await Promise.all([
      ...agents,
      idle,
    ].map(agent => agent.die!()))

    for (const { id } of agents) {
      await until({
        what: 'each agent that was working to go on in its own session',
        check: () => heard({
          id,
          text: STOPPED,
        }).length === 1,
      })
    }

    expect(heard({
      id: idle.id,
      text: STOPPED,
    })).toEqual([])
    const [
      notice,
      ...more
    ] = notices({ titan })
    expect(more).toEqual([])
    expect(notice).toContain('several agents at once')

    for (const name of [
      'Titan',
      'Task claude-job',
      'Task codex-job',
      'Task idle-job',
    ]) {
      expect(notice).toContain(name)
    }

    await until({
      what: 'the resumed turns to finish with nothing left to ask',
      check: () => {
        const { cards } = loadTitan({ titanId: titan.id }).state

        return Object.values(cards).every(card => {
          const working = (card.sessionActivity ?? card.activity) === 'working'

          return !working && !card.attention.some(item => item.kind === 'interrupted')
        })
      },
    })
  },
)

test(
  'an agent that dies alone, or agents that crash with an error, stay stopped and say why',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Plan the week'),
      hold: true,
    })
    const main = await titan.chat({ text: 'Plan the week' })
    await main.die!()
    await until({
      what: 'the chat to say why Titan stopped',
      check: () => notices({ titan }).some(text => text.includes('exited with code 143')),
    })

    const crashing = await Promise.all([
      'first',
      'second',
    ].map(key => busyWorker({
      titan,
      key,
      harness: 'claude',
    })))
    await Promise.all(crashing.map(agent => agent.die!({ code: 1 })))
    await until({
      what: 'both crashed turns to end',
      check: () => {
        const cards = Object.values(loadTitan({ titanId: titan.id }).state.cards)

        return crashing.every(agent => {
          const card = cards.find(card => card.agent?.sessionId === agent.id)

          return card && (card.sessionActivity ?? card.activity) !== 'working'
        })
      },
    })

    for (const { id } of [
      main,
      ...crashing,
    ]) {
      expect(heard({
        id,
        text: STOPPED,
      })).toEqual([])
    }

    expect(notices({ titan }).join('\n')).not.toContain(STOPPED)
  },
)
