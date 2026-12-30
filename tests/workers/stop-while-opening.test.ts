// Runs for: apps/server/workers, apps/server/titan, apps/server/runner, apps/server/projects, apps/server/messages
// Holds: Stop while an agent is still opening: the opening ends, nothing starts afterwards, the message says that it was not delivered, and only a person sends it again.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { followUpSteering } from '#messages/inbox-follow-up.ts'
import { taskLeasePresent } from '#routine-helper/leases.ts'
import { loadTitan } from '#store/store.ts'
import { taskStateLines } from '#titan/digest.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { startSignal } from '#workers/running-starts.ts'
import { until, type Othrys, type Titan } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { alive, forgetHeard, heardWith, holdOpenings, startWithRunnerAgents } from '../setup/runner-agents.ts'
import { editSettings } from '../setup/settings-file.ts'
import { git } from '../setup/upgrade.ts'

const RUNNERS = [
  { runner: 'off' },
  { runner: 'on' },
] as const
type Runner = (typeof RUNNERS)[number]['runner']

let othrys: Othrys
let inUse: Runner = 'on'

beforeAll(async () => {
  othrys = await startWithRunnerAgents({ idleDelay: 200 })
  const folder = join(
    process.env.TMPDIR!,
    'codex-other',
  )
  mkdirSync(folder)
  editSettings({
    change: ({ document }) => {
      document.accounts['codex:other'] = {
        provider: 'codex',
        folder,
      }
    },
  })
})

afterEach(forgetHeard)

const use = async ({ runner }: { runner: Runner }) => {
  if (runner === inUse) {
    return
  }

  editSettings({
    change: ({ document }) => {
      document.global.agentsInRunner = runner === 'on'
    },
  })
  await othrys.restart()
  inUse = runner
}

const holdOpening = ({
  runner,
  task,
}: {
  runner: Runner
  task: string
}) => {
  if (runner === 'off') {
    return othrys.codex.holdStart(task === TITAN_CARD ? { titan: true } : { task })
  }

  const {
    opening,
    release,
  } = holdOpenings()
  let first: number | undefined

  return {
    release,
    entered: () => {
      first ??= opening()

      return first !== undefined
    },
    ended: async () => !await alive({ pid: first! }),
  }
}

const heard = ({ text }: { text: string }) => [
  ...heardWith({ text }).map(({ input }) => input),
  ...othrys.codex.sessions.flatMap(session => session.received),
].filter(input => input.includes(text)).length

const card = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => loadTitan({ titanId: titan.id }).state.cards[id]!

const stopNote = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => card({
  titan,
  id,
}).attention.find(({ kind }) => kind === 'interrupted')?.text

const createTask = async ({
  titan,
  key,
  where,
}: {
  titan: Titan
  key: string
  where?: string[]
}) => {
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      key,
      '--title',
      `Task ${key}`,
      '--brief',
      `The brief of ${key} in ${titan.id}`,
      ...where ?? [
        '--folder',
        titan.folder({ name: key }),
      ],
    ],
  })

  return (await titan.task({ key })).id
}

const say = ({
  titan,
  id,
  text,
  account = 'codex:test',
}: {
  titan: Titan
  id: string
  text: string
  account?: string
}) => titan.owner({
  args: id === TITAN_CARD ? [
    'send',
    '--text',
    text,
  ] : [
    'task',
    'send',
    id,
    '--text',
    text,
    '--harness',
    'codex',
    '--account',
    account,
  ],
})

const finished = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => until({
  what: 'the turn to end',
  check: () => card({
    titan,
    id,
  }).sessionActivity === 'finished',
})

const closed = ({
  titan,
  runner,
  id,
  first,
}: {
  titan: Titan
  runner: Runner
  id: string
  first: string
}) => until({
  what: 'the idle worker to close',
  check: async () => runner === 'on' ? !await alive({ pid: heardWith({ text: first })[0]!.pid })
    : othrys.codex.sessions.find(session => session.id === card({
      titan,
      id,
    }).agent?.sessionId)?.closed,
})

const heardByWorker = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => {
  const session = card({
    titan,
    id,
  }).agent?.sessionId

  return [
    ...heardWith({ text: '' }).filter(({ thread }) => thread === session)
      .map(({ input }) => input),
    ...[
      ...othrys.codex.sessions,
      ...othrys.claude.sessions,
    ].filter(({ id }) => id === session).flatMap(({ received }) => received),
  ]
}

const instruct = async ({
  titan,
  id,
  text,
}: {
  titan: Titan
  id: string
  text: string
}) => (await titan.owner({
  args: [
    'send',
    '--task',
    id,
    '--text',
    text,
    '--actor',
    'titan',
    '--about',
    'update',
  ],
})).reply.reply as string

const stateFile = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => taskStateLines({
  state: loadTitan({ titanId: titan.id }).state,
  card: card({
    titan,
    id,
  }),
}).join('\n')

const receiptOf = async ({
  titan,
  id,
  text,
}: {
  titan: Titan
  id: string
  text: string
}) => (await titan.owner({
  args: [
    'task',
    'chat',
    id,
  ],
})).thread.entries.find((entry: { text: string }) => entry.text === text) as {
  receipt: string
  waiting?: string
}

const expectWaiting = async ({
  titan,
  id,
  text,
  reply,
}: {
  titan: Titan
  id: string
  text: string
  reply: string
}) => {
  await until({
    what: 'the message to read as waiting',
    check: () => card({
      titan,
      id,
    }).replies?.some(sent => sent.id === reply && sent.state === 'queued'),
  })
  expect(await receiptOf({
    titan,
    id,
    text,
  })).toMatchObject({
    receipt: 'queued',
    waiting: 'The worker is stopped and hears this with its next message',
  })
  expect(stateFile({
    titan,
    id,
  })).toContain(`not heard by the worker yet: ${reply} from titan, "${text}"`)
}

const hears = ({ text }: { text: string }) => until({
  what: `an agent to hear "${text}"`,
  check: () => heard({ text }) > 0,
})

const stop = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => titan.owner({
  args: id === TITAN_CARD ? [
    'titan',
    'stop',
  ] : [
    'task',
    'stop',
    id,
  ],
})

async function stopWhileOpening<T>({
  titan,
  runner,
  id,
  begin,
}: {
  titan: Titan
  runner: Runner
  id: string
  begin(): Promise<T>
}): Promise<T> {
  const opening = holdOpening({
    runner,
    task: id,
  })
  onTestFinished(() => opening.release())
  const begun = begin()
  await until({
    what: 'the agent to begin to open',
    check: opening.entered,
  })
  expect((await stop({
    titan,
    id,
  })).stopped).toBe(id === TITAN_CARD ? 'titan' : id)
  await until({
    what: 'the opening to end',
    check: opening.ended,
  })

  if (runner === 'on') {
    opening.release()
  }

  return await begun
}

const expectNotDelivered = async ({
  titan,
  id,
  text,
}: {
  titan: Titan
  id: string
  text: string
}) => {
  const reply = await until({
    what: 'the message to be settled',
    check: () => card({
      titan,
      id,
    }).replies?.find(reply => reply.text === text && reply.state !== 'queued'),
  })
  expect(reply).toMatchObject({
    state: 'failed',
    detail: 'stopped',
  })
  expect(heard({ text })).toBe(0)
}

const expectNoAgent = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => {
  const {
    agent,
    sessionIds = [],
    brief,
    key,
  } = card({
    titan,
    id,
  })
  expect({
    agent,
    sessionIds,
    brief,
    leased: taskLeasePresent({
      titanId: titan.id,
      task: id,
    }),
  }).toEqual({
    agent: undefined,
    sessionIds: [],
    brief: `The brief of ${key} in ${titan.id}`,
    leased: false,
  })
  expect(stopNote({
    titan,
    id,
  })).toContain('The owner stopped this start before the agent got anything')
}

test.each(RUNNERS)(
  'Stop ends the first start of a task that a message began, and the message starts it when a person sends it again (runner $runner)',
  async ({ runner }) => {
    await use({ runner })
    const titan = await othrys.titan()
    const id = await createTask({
      titan,
      key: `message-${runner}`,
    })
    const text = `Begin the work in ${titan.id}`
    const send = () => say({
      titan,
      id,
      text,
    })
    await stopWhileOpening({
      titan,
      runner,
      id,
      begin: send,
    })
    await expectNotDelivered({
      titan,
      id,
      text,
    })
    expectNoAgent({
      titan,
      id,
    })

    await send()
    await hears({ text })
    await finished({
      titan,
      id,
    })
    expect(heard({ text })).toBe(1)
    expect(stopNote({
      titan,
      id,
    })).toBeUndefined()
  },
)

test.each(RUNNERS)(
  'Stop ends a start by command, which says so, and the next start works at once (runner $runner)',
  async ({ runner }) => {
    await use({ runner })
    const titan = await othrys.titan()
    const key = `command-${runner}`
    const id = await createTask({
      titan,
      key,
    })
    const args = [
      'task',
      'start',
      id,
      '--harness',
      'codex',
      '--account',
      'codex:test',
    ]
    expect(await stopWhileOpening({
      titan,
      runner,
      id,
      begin: () => titan.ownerRefused({ args }),
    })).toMatchObject({
      code: 'START_STOPPED',
      error: 'stopped before the agent got anything',
    })
    expectNoAgent({
      titan,
      id,
    })
    const text = `The brief of ${key} in ${titan.id}`
    expect(heard({ text })).toBe(0)

    await titan.owner({ args })
    await hears({ text })
    await finished({
      titan,
      id,
    })
    expect(heard({ text })).toBe(1)
  },
)

test(
  'Stop while a task gets its folder leaves a whole folder, no agent and no lease, and the next start uses that folder',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    const making = join(
      process.env.TMPDIR!,
      `${titan.id}-making`,
    )
    const held = `${making}-held`
    const hook = join(
      project,
      '.git',
      'hooks',
      'post-checkout',
    )
    writeFileSync(
      held,
      '',
    )
    onTestFinished(() => rmSync(
      held,
      { force: true },
    ))
    writeFileSync(
      hook,
      `#!/bin/sh\ntouch "${making}"\nwhile [ -e "${held}" ]; do sleep 0.05; done\n`,
    )
    chmodSync(
      hook,
      0o755,
    )
    const key = 'in-a-copy'
    const id = await createTask({
      titan,
      key,
      where: [
        '--project',
        'shop',
      ],
    })
    const args = [
      'task',
      'start',
      id,
      '--harness',
      'codex',
      '--account',
      'codex:test',
    ]
    const refused = titan.ownerRefused({ args })
    await until({
      what: 'the folder to be in the making',
      check: () => existsSync(making),
    })
    const stopping = stop({
      titan,
      id,
    })
    await until({
      what: 'the stop to reach the start',
      check: () => startSignal({ task: id }).aborted,
    })
    rmSync(held)
    expect((await stopping).stopped).toBe(id)
    expect(await refused).toMatchObject({ code: 'START_STOPPED' })
    expectNoAgent({
      titan,
      id,
    })
    const { copy } = card({
      titan,
      id,
    })
    expect(existsSync(join(
      copy!.path,
      'README.md',
    ))).toBe(true)

    const { agent } = await titan.owner({ args })
    expect(agent.folder).toBe(copy!.path)
    await hears({ text: `The brief of ${key} in ${titan.id}` })
    expect(git({
      cwd: project,
      args: [
        'worktree',
        'list',
        '--porcelain',
      ],
    }).match(/^worktree /gm)).toHaveLength(2)
  },
)

test.each(RUNNERS)(
  'Stop ends the opening of a worker that had closed, and the same conversation goes on when the message is sent again (runner $runner)',
  async ({ runner }) => {
    await use({ runner })
    const titan = await othrys.titan()
    const id = await createTask({
      titan,
      key: `closed-${runner}`,
    })
    const first = `Finish at once in ${titan.id}`
    await say({
      titan,
      id,
      text: first,
    })
    await finished({
      titan,
      id,
    })
    const { agent } = card({
      titan,
      id,
    })
    const text = `Wake up again in ${titan.id}`
    const send = () => say({
      titan,
      id,
      text,
    })
    await closed({
      titan,
      runner,
      id,
      first,
    })
    await stopWhileOpening({
      titan,
      runner,
      id,
      begin: send,
    })
    await expectNotDelivered({
      titan,
      id,
      text,
    })
    expect(stopNote({
      titan,
      id,
    })).toBe('The owner stopped this agent')

    await send()
    await hears({ text })
    await finished({
      titan,
      id,
    })
    expect(heard({ text })).toBe(1)
    expect(card({
      titan,
      id,
    }).agent?.sessionId).toBe(agent!.sessionId)
  },
)

test.each([
  {
    runner: 'off',
    next: 'a message of the owner',
  },
  {
    runner: 'on',
    next: 'a message of the owner',
  },
  {
    runner: 'on',
    next: 'a message of Titan',
  },
  {
    runner: 'off',
    next: 'a Start',
  },
] as const)(
  'a message of Titan that Stop kept from the worker waits, also over a pause and a restart, starts nothing, and is heard once before $next (runner $runner)',
  async ({
    runner,
    next,
  }) => {
    await use({ runner })
    const titan = await othrys.titan()
    const id = await createTask({
      titan,
      key: `instructed-${runner}-${next.split(' ').at(-1)!.toLowerCase()}`,
    })
    const first = `Finish at once in ${titan.id}`
    await say({
      titan,
      id,
      text: first,
    })
    await finished({
      titan,
      id,
    })
    await closed({
      titan,
      runner,
      id,
      first,
    })
    const before = heardByWorker({
      titan,
      id,
    })
    const text = `An instruction in ${titan.id}`
    const waiting = {
      titan,
      id,
      text,
      reply: await stopWhileOpening({
        titan,
        runner,
        id,
        begin: () => instruct({
          titan,
          id,
          text,
        }),
      }),
    }
    await expectWaiting(waiting)
    await followUpSteering({
      titanId: titan.id,
      now: Date.parse('2099-01-01T00:00:00.000Z'),
    })
    await titan.owner({ args: ['pause'] })
    await titan.owner({ args: ['resume'] })
    await othrys.restart({ restored: { id: titan.id } })
    await expectWaiting(waiting)
    expect(card({
      titan,
      id,
    }).sessionActivity).toBe('interrupted')
    expect(heardByWorker({
      titan,
      id,
    })).toEqual(before)
    expect(loadTitan({ titanId: titan.id }).state.contextNotes
      ?.filter(note => note.wake?.kind === 'instruction unread') ?? []).toEqual([])

    const then = `Go on in ${titan.id}`
    const goOn = {
      'a message of the owner': () => say({
        titan,
        id,
        text: then,
      }),
      'a message of Titan': () => instruct({
        titan,
        id,
        text: then,
      }),
      'a Start': () => titan.owner({
        args: [
          'task',
          'start',
          id,
          '--prompt',
          then,
        ],
      }),
    }
    await goOn[next]()
    await hears({ text: then })
    await finished({
      titan,
      id,
    })
    const words = heardByWorker({
      titan,
      id,
    }).slice(before.length)
      .join('\n')
    expect(words.split(text)).toHaveLength(2)
    expect(words.split(then)).toHaveLength(2)
    expect(words.indexOf(text)).toBeLessThan(words.indexOf(then))
    await until({
      what: 'the message to read as delivered',
      check: async () => (await receiptOf(waiting)).receipt === 'delivered',
    })
    expect(stateFile({
      titan,
      id,
    })).not.toContain('not heard by the worker yet')
  },
)

test(
  'a message of Titan that a working agent had not taken when Stop came waits, and is heard once before the next message',
  async () => {
    await use({ runner: 'off' })
    const titan = await othrys.titan()
    const id = await createTask({
      titan,
      key: 'mid-turn',
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      partial: 'Working',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        id,
        '--harness',
        'claude',
      ],
    })
    const heardSoFar = () => heardByWorker({
      titan,
      id,
    })
    await until({
      what: 'the worker to start its turn',
      check: () => heardSoFar().length === 1,
    })
    const text = `An instruction in ${titan.id}`
    const reply = await instruct({
      titan,
      id,
      text,
    })
    await stop({
      titan,
      id,
    })
    await expectWaiting({
      titan,
      id,
      text,
      reply,
    })
    const then = `Go on in ${titan.id}`
    await titan.owner({
      args: [
        'task',
        'send',
        id,
        '--text',
        then,
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the worker to hear both',
      check: () => heardSoFar().join('\n')
        .includes(then),
    })
    const words = heardSoFar().join('\n')
    expect(words.split(text)).toHaveLength(2)
    expect(words.indexOf(text)).toBeLessThan(words.indexOf(then))
  },
)

test.each(RUNNERS)(
  'Stop ends a change of agent, and the agent before it stays with the task (runner $runner)',
  async ({ runner }) => {
    await use({ runner })
    const titan = await othrys.titan()
    const id = await createTask({
      titan,
      key: `change-${runner}`,
    })
    await say({
      titan,
      id,
      text: `Finish at once in ${titan.id}`,
    })
    await finished({
      titan,
      id,
    })
    const before = card({
      titan,
      id,
    }).agent!
    const text = `For another account in ${titan.id}`
    await stopWhileOpening({
      titan,
      runner,
      id,
      begin: () => say({
        titan,
        id,
        text,
        account: 'codex:other',
      }),
    })
    await expectNotDelivered({
      titan,
      id,
      text,
    })
    expect(card({
      titan,
      id,
    }).agent?.sessionId).toBe(before.sessionId)

    const next = `Go on as before in ${titan.id}`
    await say({
      titan,
      id,
      text: next,
    })
    await hears({ text: next })
    expect(card({
      titan,
      id,
    }).agent?.sessionId).toBe(before.sessionId)
    expect(heard({ text })).toBe(0)
  },
)

test.each(RUNNERS)(
  'Stop ends the opening of Titan, and its next message does not wait for it (runner $runner)',
  async ({ runner }) => {
    await use({ runner })
    const titan = await othrys.titan()
    const text = `Plan the day in ${titan.id}`
    await stopWhileOpening({
      titan,
      runner,
      id: TITAN_CARD,
      begin: () => say({
        titan,
        id: TITAN_CARD,
        text,
      }),
    })
    await until({
      what: 'the message to say that it was stopped',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.find(message => message.text === text)?.stopped,
    })
    const next = `Plan the week in ${titan.id}`
    await say({
      titan,
      id: TITAN_CARD,
      text: next,
    })
    await hears({ text: next })
    expect(heard({ text: next })).toBe(1)
    expect(heard({ text })).toBe(0)
  },
)
