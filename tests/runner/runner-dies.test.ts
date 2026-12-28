// Runs for: apps/server/runner, apps/server/workers, apps/server/titan, apps/server/messages
// Holds: what happens to the running turns when the runner dies under Othrys: each goes on once in a new runner, and stops when that one dies too.
import { afterEach, beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { until, type Othrys, type Titan } from '../setup/othrys.ts'
import { forgetHeard, heard, heardWith, holdTurns, letGo, startWithRunnerAgents, startWorker, stopRunner } from '../setup/runner-agents.ts'

const WORKER_GOES_ON = 'stopped during your turn; continue'
const TITAN_GOES_ON = 'cut your last turn'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startWithRunnerAgents()
})

afterEach(forgetHeard)

const card = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => loadTitan({ titanId: titan.id }).state.cards[id]!

const finished = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => until({
  what: `the turn of ${id} to end`,
  check: () => card({
    titan,
    id,
  }).sessionActivity === 'finished',
})

const say = ({
  titan,
  key,
  text,
}: {
  titan: Titan
  key?: string
  text: string
}) => titan.owner({
  args: key ? [
    'task',
    'send',
    key,
    '--text',
    text,
    '--harness',
    'codex',
  ] : [
    'send',
    '--text',
    text,
  ],
})

const heardBy = ({
  thread,
  text,
}: {
  thread: string
  text: string
}) => heardWith({ text }).filter(message => message.thread === thread)

const startAgent = async ({
  titan,
  kind,
}: {
  titan: Titan
  kind: 'Titan' | 'worker'
}) => {
  const text = `Work as ${kind} until the runner dies`

  if (kind === 'worker') {
    const { thread } = await startWorker({
      titan,
      key: 'dies-twice',
      brief: text,
    })
    const { id } = await titan.task({ key: 'dies-twice' })

    return {
      id,
      key: 'dies-twice',
      thread,
      goesOn: WORKER_GOES_ON,
    }
  }

  await say({
    titan,
    text,
  })
  const { thread } = await until({
    what: 'Titan to hear the owner',
    check: () => heardWith({ text })[0],
  })

  return {
    id: TITAN_CARD,
    key: undefined,
    thread,
    goesOn: TITAN_GOES_ON,
  }
}

test.each([
  { signal: 'SIGKILL' },
  { signal: 'SIGTERM' },
] as const)(
  'after $signal ends the runner, every cut turn goes on once in a new one, and a message lost with it is sent again once',
  async ({ signal }) => {
    const titan = await othrys.titan()
    const lost = await startWorker({
      titan,
      key: 'loses-its-message',
      brief: 'Finish this first',
    })
    const { id: losing } = await titan.task({ key: 'loses-its-message' })
    await finished({
      titan,
      id: losing,
    })
    const idle = await startWorker({
      titan,
      key: 'idle',
      brief: 'Finish this and wait',
    })
    const { id: waiting } = await titan.task({ key: 'idle' })
    await finished({
      titan,
      id: waiting,
    })
    await say({
      titan,
      text: 'Think until the runner dies [hold:titan]',
    })
    const main = await until({
      what: 'Titan to hear the owner',
      check: () => heardWith({ text: 'Think until the runner dies' })[0],
    })
    const working = await startWorker({
      titan,
      key: 'works-on',
      brief: 'Work until the runner dies [hold:worker]',
    })
    const { id: worksOn } = await titan.task({ key: 'works-on' })
    const text = 'Taken and lost [unwritten]'
    await say({
      titan,
      key: 'loses-its-message',
      text,
    })
    await until({
      what: 'the message to count as delivered',
      check: () => card({
        titan,
        id: losing,
      }).replies?.some(reply => reply.text === text && reply.state === 'delivered'),
    })

    await stopRunner({
      othrys,
      signal,
    })
    letGo({ hold: 'titan' })
    letGo({ hold: 'worker' })
    const resumed = await Promise.all([
      {
        ...main,
        text: TITAN_GOES_ON,
      },
      {
        ...working,
        text: WORKER_GOES_ON,
      },
      {
        ...lost,
        text,
      },
    ].map(agent => until({
      what: `"${agent.text}" to reach a new agent`,
      check: () => heardBy(agent).find(({ pid }) => pid !== agent.pid),
    })))
    expect(new Set(resumed.map(({ parent }) => parent)).size).toBe(1)
    expect(resumed[0]!.parent).not.toBe(main.parent)

    await finished({
      titan,
      id: TITAN_CARD,
    })
    await finished({
      titan,
      id: worksOn,
    })
    expect(heardBy({
      thread: main.thread,
      text: TITAN_GOES_ON,
    })).toHaveLength(1)
    expect(heard().filter(({ thread }) => thread === working.thread)).toHaveLength(2)
    expect(heardBy({
      thread: lost.thread,
      text,
    })).toHaveLength(2)
    expect(heardBy({
      thread: lost.thread,
      text: WORKER_GOES_ON,
    })).toEqual([])
    expect(heard().filter(({ thread }) => thread === idle.thread)).toHaveLength(1)
    expect([
      TITAN_CARD,
      worksOn,
      losing,
      waiting,
    ].flatMap(id => card({
      titan,
      id,
    }).attention.filter(({ kind }) => kind === 'interrupted'))).toEqual([])
  },
)

test.each([
  {
    twice: 'worker',
    once: 'Titan',
  },
  {
    twice: 'Titan',
    once: 'worker',
  },
] as const)(
  'a turn of the $twice whose runner dies twice stops and says so, while the $once goes on, and the next message continues it',
  async ({
    twice,
    once,
  }) => {
    const titan = await othrys.titan()
    const release = holdTurns()
    const stopped = await startAgent({
      titan,
      kind: twice,
    })
    await stopRunner({ othrys })
    await until({
      what: 'the turn to go on in a new runner',
      check: () => heardBy({
        ...stopped,
        text: stopped.goesOn,
      })[0],
    })
    const other = await startAgent({
      titan,
      kind: once,
    })
    await stopRunner({ othrys })
    await until({
      what: 'the other turn to go on',
      check: () => heardBy({
        ...other,
        text: other.goesOn,
      })[0],
    })
    const notice = await until({
      what: 'the stopped turn to say so',
      check: () => card({
        titan,
        id: stopped.id,
      }).attention.find(({ kind }) => kind === 'interrupted'),
    })
    expect(notice.text).toBe('The runner, the process that runs the agents, stopped during this turn. Send a message to continue it.')

    if (stopped.id === TITAN_CARD) {
      expect(loadTitan({ titanId: titan.id }).state.contextNotes?.some(note => note.wake?.kind === 'started')).toBe(true)
      expect(heardBy({
        ...stopped,
        text: 'started: worker session',
      })).toHaveLength(0)
    }

    release()
    await finished({
      titan,
      id: other.id,
    })
    await say({
      titan,
      key: stopped.key,
      text: 'Go on now',
    })
    await until({
      what: 'the stopped agent to hear the next message',
      check: () => heardBy({
        ...stopped,
        text: 'Go on now',
      })[0],
    })
    await finished({
      titan,
      id: stopped.id,
    })

    if (stopped.id === TITAN_CARD) {
      expect(heardBy({
        ...stopped,
        text: 'started: worker session',
      })).toHaveLength(1)
    }

    for (const agent of [
      stopped,
      other,
    ]) {
      expect(heardBy({
        ...agent,
        text: agent.goesOn,
      })).toHaveLength(1)
    }
  },
)
