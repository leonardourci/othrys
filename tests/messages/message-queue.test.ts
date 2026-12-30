// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/memory, apps/server/messages, apps/server/pauses, apps/server/titan, apps/server/workers
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { nativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { createThreadReceiver } from '#chat/thread-receive.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { useFakeClock } from '../setup/clock.ts'
import { openPage, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const QUEUED_CRATES = 30
const SAVES_IN_THE_GAP = 20
const COMMAND_ASK = 'Run the inscribe skill now: the owner sent /inscribe-compact'
const COMPACT_ASK = 'Run the inscribe skill now: the owner sent /compact'

const chatQueue = ({ titan }: { titan: Titan }) => othrys.home().scopes[titan.id]?.queue?.chat

const queuedFor = ({ titan }: { titan: Titan }) =>
  chatQueue({ titan })?.queued.map(message => message.text)

const idle = ({ titan }: { titan: Titan }) => until({
  what: 'Titan to finish its turns',
  check: () => {
    const current = chatQueue({ titan })

    return current !== undefined && !current.working && !current.holding
  },
})

const titanInputs = ({ titan }: { titan: Titan }) => othrys.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
  .flatMap(session => session.received)

const inputsWith = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titanInputs({ titan }).filter(input => input.includes(text))

const queueMessage = async ({
  titan,
  text,
  id,
}: {
  titan: Titan
  text: string
  id?: string
}) => {
  const sent = await titan.owner({
    args: [
      'send',
      '--text',
      text,
      '--queue',
      ...id === undefined ? [] : [
        '--idempotency-key',
        id,
      ],
    ],
  })
  expect(sent.state).toBe('queued')

  return sent.message as string
}

const settle = async ({
  titan,
  message,
}: {
  titan: Titan
  message: string
}) => {
  await titan.owner({
    args: [
      'titan',
      'queue',
      message,
      '--last',
    ],
  })
}

const busyTurn = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => othrys.claude.plan({
  titan: titan.id,
  text,
  hold: true,
})

test(
  'Stop everything with two queued messages starts nothing, and Resume sends both once, together and in order',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Start the reading list' })
    await idle({ titan })

    const busy = busyTurn({
      titan,
      text: 'Keep working on it',
    })
    await titan.chat({ text: 'Keep working on it' })
    await queueMessage({
      titan,
      text: 'Use the card component',
    })
    const second = await queueMessage({
      titan,
      text: 'Keep the toggle on the right',
    })
    expect(inputsWith({
      titan,
      text: 'Use the card component',
    })).toEqual([])

    await titan.owner({ args: ['pause'] })
    busy.release()
    await until({
      what: 'Titan to stop',
      check: () => chatQueue({ titan })?.working === false,
    })
    await settle({
      titan,
      message: second,
    })
    expect(inputsWith({
      titan,
      text: 'Use the card component',
    })).toEqual([])

    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the queued messages to reach Titan',
      check: () => inputsWith({
        titan,
        text: 'Keep the toggle on the right',
      }).length === 1,
    })
    await idle({ titan })

    const [turn] = inputsWith({
      titan,
      text: 'Use the card component',
    })
    expect(inputsWith({
      titan,
      text: 'Use the card component',
    })).toHaveLength(1)
    expect(turn).toContain('Keep the toggle on the right')
    expect(turn!.indexOf('Use the card component')).toBeLessThan(turn!.indexOf('Keep the toggle on the right'))
  },
)

test(
  'Stop holds what is queued until the owner writes again and nothing queued later, and a failed turn holds the queue until the owner sends a message now',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Begin' })
    await idle({ titan })

    busyTurn({
      titan,
      text: 'Count the shelves',
    })
    await titan.chat({ text: 'Count the shelves' })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await until({
      what: 'Titan to stop with nothing queued',
      check: () => chatQueue({ titan })?.working === false,
    })
    await queueMessage({
      titan,
      text: 'Then label the boxes',
    })
    await until({
      what: 'a message queued after Stop to go at once',
      check: () => inputsWith({
        titan,
        text: 'Then label the boxes',
      }).length === 1,
    })
    await idle({ titan })

    busyTurn({
      titan,
      text: 'A long task',
    })
    await titan.chat({ text: 'A long task' })
    const waiting = await queueMessage({
      titan,
      text: 'Add an empty state',
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await until({
      what: 'Titan to stop',
      check: () => chatQueue({ titan })?.working === false,
    })
    await settle({
      titan,
      message: waiting,
    })
    expect(inputsWith({
      titan,
      text: 'Add an empty state',
    })).toEqual([])

    await titan.chat({ text: 'Carry on' })
    await until({
      what: 'the queued message to follow the owner\'s new one',
      check: () => inputsWith({
        titan,
        text: 'Add an empty state',
      }).length === 1,
    })
    await idle({ titan })
    expect(inputsWith({
      titan,
      text: 'Add an empty state',
    })).toHaveLength(1)

    const failing = othrys.claude.plan({
      titan: titan.id,
      text: 'This turn fails',
      hold: true,
      claudeTurnError: 'API Error: 529 Overloaded',
    })
    await titan.chat({ text: 'This turn fails' })
    const behind = await queueMessage({
      titan,
      text: 'Sort finished books last',
    })
    failing.release()
    await idle({ titan })
    await settle({
      titan,
      message: behind,
    })
    expect(inputsWith({
      titan,
      text: 'Sort finished books last',
    })).toEqual([])

    await titan.owner({
      args: [
        'titan',
        'queue',
        behind,
        '--now',
      ],
    })
    await until({
      what: 'the message sent now to reach Titan',
      check: () => inputsWith({
        titan,
        text: 'Sort finished books last',
      }).length === 1,
    })
    await idle({ titan })
    await titan.chat({ text: 'Anything else on the list?' })
    await idle({ titan })
    expect(inputsWith({
      titan,
      text: 'Sort finished books last',
    })).toHaveLength(1)
  },
)

test(
  'a queued message sent now to a paused Titan resumes it, leaves the queue at once and arrives once though a restart cuts its delivery',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    const heard = () => othrys.codex.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
      .flatMap(session => session.received)
      .filter(input => input.includes('Count the till'))
    await titan.owner({ args: ['pause'] })
    const start = othrys.codex.holdStart({ titan: true })

    const message = await queueMessage({
      titan,
      text: 'Count the till',
    })
    await titan.owner({
      args: [
        'titan',
        'queue',
        message,
        '--now',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.pause).toBeFalsy()
    await until({
      what: 'Titan\'s start to be held',
      check: () => start.entered(),
    })
    await until({
      what: 'the message to leave the queue before Titan takes it',
      check: () => queuedFor({ titan })?.length === 0,
    })

    await othrys.restart({
      restored: titan,
      whileStopped: () => start.release(),
    })
    await until({
      what: 'the message sent now to reach Titan after the restart',
      check: () => heard().length > 0,
    })
    await idle({ titan })
    expect(heard()).toHaveLength(1)
  },
)

test(
  'a restart keeps the queue in the owner\'s order',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Plan the list' })
    await idle({ titan })
    await titan.owner({ args: ['pause'] })

    const first = await queueMessage({
      titan,
      text: 'First thing',
    })
    const second = await queueMessage({
      titan,
      text: 'Second thing',
    })
    const dropped = await queueMessage({
      titan,
      text: 'Dropped thing',
    })
    const third = await queueMessage({
      titan,
      text: 'Third thing',
    })
    await titan.owner({
      args: [
        'titan',
        'queue',
        third,
        '--before',
        first,
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'queue',
        second,
        '--text',
        'Second thing, edited',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'cancel',
        dropped,
      ],
    })

    await othrys.restart()
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the queue to reach Titan after the restart',
      check: () => inputsWith({
        titan,
        text: 'Second thing',
      }).length === 1,
    })

    await idle({ titan })

    const turns = inputsWith({
      titan,
      text: 'Second thing',
    })
    expect(turns).toHaveLength(1)
    const [turn] = turns
    expect(turn).toContain('Second thing, edited')
    expect(turn).not.toContain('Dropped thing')
    expect(turn!.indexOf('Third thing')).toBeGreaterThanOrEqual(0)
    expect(turn!.indexOf('Third thing')).toBeLessThan(turn!.indexOf('First thing'))
    expect(turn!.indexOf('First thing')).toBeLessThan(turn!.indexOf('Second thing'))
  },
)

test(
  'after a restart that cuts its turn Titan is told to answer the message of that turn, and neither one still queued nor one the owner removed',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Open the garden' })
    await idle({ titan })
    busyTurn({
      titan,
      text: 'Rake the leaves',
    })
    await titan.chat({ text: 'Rake the leaves' })
    const queued = [
      await queueMessage({
        titan,
        text: 'Trim the hedge',
      }),
      await queueMessage({
        titan,
        text: 'Burn the old bench',
      }),
    ]
    await titan.owner({
      args: [
        'titan',
        'cancel',
        queued[1]!,
      ],
    })
    await othrys.restart({ restored: titan })
    const resumed = await until({
      what: 'Titan to hear of the cut turn',
      check: () => titanInputs({ titan }).find(input => input.includes('restart cut your last turn')),
    })
    const { titanMessages } = loadTitan({ titanId: titan.id }).state
    const cut = titanMessages!.find(message => message.text === 'Rake the leaves')!.id
    const named = [...resumed.matchAll(/Read owner message "([^"]+)"/g)].map(([
      , id,
    ]) => id)
    expect(named).toEqual([cut])
    await until({
      what: 'the queued message to reach Titan',
      check: () => inputsWith({
        titan,
        text: 'Trim the hedge',
      }).length === 1,
    })
    expect(inputsWith({
      titan,
      text: 'Burn the old bench',
    })).toEqual([])
  },
)

test(
  'a queued message Titan was working on when a restart cut its turn comes back in the resumed turn and not again after it',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Open the pier' })
    await idle({ titan })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Paint the railing'),
      hold: true,
    })
    await queueMessage({
      titan,
      text: 'Paint the railing',
    })
    await until({
      what: 'Titan to work on the message',
      check: () => inputsWith({
        titan,
        text: 'Paint the railing',
      }).length === 1,
    })
    await queueMessage({
      titan,
      text: 'Sweep the pier',
    })
    await othrys.restart({ restored: titan })
    await until({
      what: 'the message behind it to follow the resumed turn',
      check: () => inputsWith({
        titan,
        text: 'Sweep the pier',
      }).length === 1,
    })
    const [
      , again,
      ...more
    ] = inputsWith({
      titan,
      text: 'Paint the railing',
    })
    expect(again).toContain('restart cut your last turn')
    expect(more).toEqual([])
  },
)

test(
  'a queued /inscribe-compact goes alone: the inscribe, then the compaction, then the messages queued after it together',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Settle how releases work' })
    await idle({ titan })

    const busy = busyTurn({
      titan,
      text: 'Finish the release notes',
    })
    await titan.chat({ text: 'Finish the release notes' })
    const asking = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
      hold: true,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await queueMessage({
      titan,
      text: '/inscribe-compact',
    })
    await queueMessage({
      titan,
      text: 'Then tag the release',
    })
    await queueMessage({
      titan,
      text: 'And post the notes',
    })
    busy.release()

    await until({
      what: 'Titan to be asked to inscribe',
      check: () => session.received.some(text => text.includes(COMMAND_ASK)),
    })
    const pass = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(pass.through),
      ],
    })
    asking.release()

    await until({
      what: 'the messages queued after the command to reach Titan',
      check: () => inputsWith({
        titan,
        text: 'Then tag the release',
      }).length === 1,
    })

    await idle({ titan })
    expect(inputsWith({
      titan,
      text: 'Then tag the release',
    })).toHaveLength(1)
    const inputs = titanInputs({ titan })
    const ask = inputs.findIndex(text => text.includes(COMMAND_ASK))
    const compact = inputs.indexOf('/compact')
    const after = inputs.findIndex(text => text.includes('Then tag the release'))
    expect(ask).toBeGreaterThanOrEqual(0)
    expect(ask).toBeLessThan(compact)
    expect(compact).toBeLessThan(after)
    expect(inputs[after]).toContain('And post the notes')
  },
)

test(
  'a message handed to Titan has left the queue and cannot be edited or cancelled, and each refused delivery brings it back with its text',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    const codexInputs = ({ text }: { text: string }) => othrys.codex.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
      .flatMap(session => session.received)
      .filter(input => input.includes(text))

    const start = othrys.codex.holdStart({ titan: true })
    const sent = await queueMessage({
      titan,
      text: 'Draft the welcome email',
    })
    await until({
      what: 'Titan\'s start to be held',
      check: () => start.entered(),
    })
    await until({
      what: 'the message to leave the queue before Titan takes it',
      check: () => queuedFor({ titan })?.length === 0,
    })
    expect((await titan.ownerRefused({
      args: [
        'titan',
        'queue',
        sent,
        '--text',
        'Draft the goodbye email',
      ],
    })).code).toBe('CONFLICT')
    expect((await titan.ownerRefused({
      args: [
        'titan',
        'cancel',
        sent,
      ],
    })).code).toBe('CONFLICT')
    start.release()
    await until({
      what: 'Titan to take the handed message',
      check: () => codexInputs({ text: 'Draft the welcome email' }).length === 1,
    })
    expect(codexInputs({ text: 'goodbye' })).toEqual([])
    await idle({ titan })

    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Plan the launch'),
      refuse: true,
    })
    const refused = await queueMessage({
      titan,
      text: 'Plan the launch',
    })
    await until({
      what: 'the refused message to come back to the queue',
      check: () => loadTitan({ titanId: titan.id }).state.messageQueue?.held?.reason === 'failed'
        && queuedFor({ titan })?.includes('Plan the launch'),
    })
    await titan.owner({
      args: [
        'titan',
        'queue',
        refused,
        '--text',
        'Plan the launch for Monday',
      ],
    })
    const sendNow = () => titan.owner({
      args: [
        'titan',
        'queue',
        refused,
        '--now',
      ],
    })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Plan the launch for Monday'),
      refuse: true,
    })
    await sendNow()
    await until({
      what: 'the message refused again to come back with its text',
      check: () => loadTitan({ titanId: titan.id }).state.messageQueue?.held?.reason === 'failed'
        && queuedFor({ titan })?.includes('Plan the launch for Monday'),
    })
    await idle({ titan })
    const refusals = codexInputs({ text: 'Plan the launch for Monday' }).length
    await sendNow()
    await until({
      what: 'the edited message to reach Titan',
      check: () => codexInputs({ text: 'Plan the launch for Monday' }).length === refusals + 1,
    })
    await idle({ titan })
    expect(queuedFor({ titan })).toEqual([])
    expect(codexInputs({ text: 'Plan the launch for Monday' })).toHaveLength(refusals + 1)
  },
)

test(
  'queued messages sent now while Titan is busy each leave the queue at once and reach Titan once, ahead of what still waits',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Open the bakery' })
    await idle({ titan })
    const busy = busyTurn({
      titan,
      text: 'Bake the bread',
    })
    await titan.chat({ text: 'Bake the bread' })
    const texts = [
      'Salt the dough',
      'Warm the oven',
    ]
    const sent: string[] = []

    for (const text of texts) {
      sent.push(await queueMessage({
        titan,
        text,
      }))
    }

    await queueMessage({
      titan,
      text: 'Sweep the kitchen',
    })

    for (const message of sent) {
      await titan.owner({
        args: [
          'titan',
          'queue',
          message,
          '--now',
        ],
      })
    }

    await until({
      what: 'only the message not sent to stay queued',
      check: () => queuedFor({ titan })?.join() === 'Sweep the kitchen',
    })
    expect(chatQueue({ titan })?.working).toBe(true)
    expect(inputsWith({
      titan,
      text: 'Sweep the kitchen',
    })).toEqual([])

    busy.release()
    await until({
      what: 'the queued message to follow once the turn ends',
      check: () => inputsWith({
        titan,
        text: 'Sweep the kitchen',
      }).length === 1,
    })
    await idle({ titan })

    const inputs = titanInputs({ titan })
    const swept = inputs.findIndex(input => input.includes('Sweep the kitchen'))

    for (const text of texts) {
      expect(inputsWith({
        titan,
        text,
      })).toHaveLength(1)
      expect(inputs.findIndex(input => input.includes(text))).toBeLessThan(swept)
    }
  },
)

const sentNowBeforeItsTurn = async ({
  titan,
  text,
  behind,
}: {
  titan: Titan
  text: string
  behind: string
}) => {
  const session = await titan.chat({ text: 'Open the shop' })
  await idle({ titan })
  const busy = busyTurn({
    titan,
    text: 'Count the till',
  })
  const starting = othrys.claude.plan({
    titan: titan.id,
    match: ({ text: heard }) => heard.includes(text),
    hold: true,
    earlierTurnEndsBeforeReceivingInput: true,
  })
  await titan.chat({ text: 'Count the till' })
  const message = await queueMessage({
    titan,
    text,
  })
  await titan.owner({
    args: [
      'titan',
      'queue',
      message,
      '--now',
    ],
  })
  await until({
    what: 'the message to enter the session',
    check: () => session.arrivedPrompts?.some(prompt => prompt.includes(text)) === true,
  })
  busy.release()
  await until({
    what: 'the running turn to end',
    check: () => session.received.at(-1)?.includes(text) === true,
  })
  const waiting = await queueMessage({
    titan,
    text: behind,
  })

  for (let save = 0; save < SAVES_IN_THE_GAP; save++) {
    await settle({
      titan,
      message: waiting,
    })
  }

  return {
    session,
    starting,
  }
}

test(
  'a message sent now that Titan takes only after the running turn reaches Titan once',
  async () => {
    const titan = await othrys.titan()
    const { starting } = await sentNowBeforeItsTurn({
      titan,
      text: 'Lock the back door',
      behind: 'Water the plants',
    })
    starting.release()
    await until({
      what: 'the message behind it to follow',
      check: () => inputsWith({
        titan,
        text: 'Water the plants',
      }).length === 1,
    })
    await idle({ titan })
    expect(inputsWith({
      titan,
      text: 'Lock the back door',
    })).toHaveLength(1)
  },
)

test(
  'a message sent now that Titan had not taken when its agent stopped goes to the next session',
  async () => {
    const titan = await othrys.titan()
    const { session } = await sentNowBeforeItsTurn({
      titan,
      text: 'Close the shutters',
      behind: 'Fold the awning',
    })
    await session.die?.()
    await until({
      what: 'both messages to reach the next session',
      check: () => [
        'Close the shutters',
        'Fold the awning',
      ].every(text => othrys.claude.sessions.some(next => next !== session
        && next.received.some(input => input.includes(text)))),
    })
  },
)

test.each([
  { phase: 'save' },
  { phase: 'compact' },
] as const)(
  'Stop during the $phase phase of /compact returns a message sent now to the queue, and sent again it reaches Titan once',
  async ({ phase }) => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Dust the shelves' })
    await idle({ titan })
    const saving = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMPACT_ASK),
      hold: true,
    })
    const compacting = othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => {
      saving.release()
      compacting.release()
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        '/compact',
      ],
    })
    await until({
      what: 'the save request to reach Titan',
      check: () => session.received.some(text =>
        text.includes(COMPACT_ASK)),
    })

    if (phase === 'compact') {
      saving.release()
      await until({
        what: 'the native compaction to start',
        check: () => loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]
          ?.compaction?.operations
          .some(operation => operation.state === 'running'),
      })
    }

    const text = 'Polish the counter'
    const message = await queueMessage({
      titan,
      text,
    })
    const sendNow = () => titan.owner({
      args: [
        'titan',
        'queue',
        message,
        '--now',
      ],
    })
    await sendNow()
    await until({
      what: 'the message to leave the queue',
      check: () => queuedFor({ titan })?.length === 0
        && (phase === 'compact' || chatQueue({ titan })?.compactInputs
          .some(input => input.text.includes(text)) === true),
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await until({
      what: 'the message to be back in the queue',
      check: () => queuedFor({ titan })?.join() === text,
    })
    await until({
      what: 'the stopped compaction inputs to settle',
      check: () => chatQueue({ titan })?.compactInputs.length === 0,
    })
    await idle({ titan })
    expect(session.arrivedPrompts?.some(prompt => prompt.includes(text))).toBe(false)
    expect(queuedFor({ titan })).toEqual([text])
    await sendNow()
    await until({
      what: 'the message to reach Titan',
      check: () => inputsWith({
        titan,
        text,
      }).length > 0,
    })
    await idle({ titan })
    expect(inputsWith({
      titan,
      text,
    })).toHaveLength(1)
  },
)

test(
  'a queued /inscribe-compact runs before the wake for a worker report that arrived behind it',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Watch the export' })
    await idle({ titan })
    await titan.startTask({ key: 'export' })
    await idle({ titan })

    const busy = busyTurn({
      titan,
      text: 'Finish the release notes',
    })
    await titan.chat({ text: 'Finish the release notes' })
    const asking = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
      hold: true,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await queueMessage({
      titan,
      text: '/inscribe-compact',
    })
    await workerLine({
      titan,
      key: 'export',
      line: 'reply: Synthetic export result behind the queue',
    })
    busy.release()

    await until({
      what: 'Titan to be asked to inscribe',
      check: () => session.received.some(text => text.includes(COMMAND_ASK)),
    })
    const pass = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(pass.through),
      ],
    })
    asking.release()

    const reportWake = () => titanInputs({ titan })
      .findIndex(text => text.includes('<othrys-wake>Check the current open items')
        && text.includes('Synthetic export result behind the queue'))
    await until({
      what: 'the report to wake Titan after the queued command',
      check: () => reportWake() >= 0,
    })
    const inputs = titanInputs({ titan })
    const ask = inputs.findIndex(text => text.includes(COMMAND_ASK))
    const compact = inputs.indexOf('/compact')
    expect(ask).toBeGreaterThanOrEqual(0)
    expect(ask).toBeLessThan(compact)
    expect(compact).toBeLessThan(reportWake())
  },
)

const sendToTask = async ({
  titan,
  key,
  text,
  queue = false,
}: {
  titan: Titan
  key: string
  text: string
  queue?: boolean
}) => (await titan.owner({
  args: [
    'task',
    'send',
    key,
    '--harness',
    'claude',
    '--text',
    text,
    ...queue ? ['--queue'] : [],
  ],
})).reply as string

const heardBy = ({
  worker,
  text,
}: {
  worker: { received: string[] }
  text: string
}) => worker.received.filter(input => input.includes(text))

test(
  'a task\'s queued messages wait for its worker\'s turn, then go once, in the owner\'s order, edited and without the removed one',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'shelf' })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    await sendToTask({
      titan,
      key: 'shelf',
      text: 'Build the shelf view',
    })
    await until({
      what: 'the worker\'s turn to be held',
      check: () => heardBy({
        worker,
        text: 'Build the shelf view',
      }).length === 1,
    })

    const first = await sendToTask({
      titan,
      key: 'shelf',
      text: 'Group books by author',
      queue: true,
    })
    const dropped = await sendToTask({
      titan,
      key: 'shelf',
      text: 'Add a dark cover style',
      queue: true,
    })
    const last = await sendToTask({
      titan,
      key: 'shelf',
      text: 'Keep it under 200 lines',
      queue: true,
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'shelf',
        last,
        '--before',
        first,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'shelf',
        first,
        '--text',
        'Group books by author, then title',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'shelf',
        dropped,
        '--remove',
      ],
    })
    expect(heardBy({
      worker,
      text: 'Group books by author',
    })).toEqual([])

    busy.release()
    await until({
      what: 'the queued messages to reach the worker',
      check: () => heardBy({
        worker,
        text: 'Group books by author, then title',
      }).length === 1,
    })
    const order = [
      'Keep it under 200 lines',
      'Group books by author, then title',
    ].map(text => worker.received.findIndex(input => input.includes(text)))
    expect(order[0]).toBeGreaterThan(worker.received.findIndex(input => input.includes('Build the shelf view')))
    expect(order[0]).toBeLessThan(order[1]!)
    expect(heardBy({
      worker,
      text: 'Add a dark cover style',
    })).toEqual([])
    expect((await titan.ownerRefused({
      args: [
        'task',
        'queued',
        'shelf',
        first,
        '--text',
        'Too late',
      ],
    })).code).toBe('CONFLICT')
  },
)

test(
  'Stop holds a task\'s queue until the owner writes to it again, and a message sent now goes ahead of the queue',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'till' })
    othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    await sendToTask({
      titan,
      key: 'till',
      text: 'Count the coins',
    })
    await until({
      what: 'the worker\'s turn to be held',
      check: () => heardBy({
        worker,
        text: 'Count the coins',
      }).length === 1,
    })
    const waiting = await sendToTask({
      titan,
      key: 'till',
      text: 'Then count the notes',
      queue: true,
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        'till',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'till',
        waiting,
        '--last',
      ],
    })
    expect(heardBy({
      worker,
      text: 'Then count the notes',
    })).toEqual([])

    await sendToTask({
      titan,
      key: 'till',
      text: 'Start again',
    })
    await until({
      what: 'the queued message to follow the owner\'s new one',
      check: () => heardBy({
        worker,
        text: 'Then count the notes',
      }).length === 1,
    })

    const closing = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    await sendToTask({
      titan,
      key: 'till',
      text: 'Close the till',
    })
    await until({
      what: 'the next turn to be held',
      check: () => heardBy({
        worker,
        text: 'Close the till',
      }).length === 1,
    })
    await sendToTask({
      titan,
      key: 'till',
      text: 'Then sweep the floor',
      queue: true,
    })
    const urgent = await sendToTask({
      titan,
      key: 'till',
      text: 'Lock the drawer first',
      queue: true,
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'till',
        urgent,
        '--now',
      ],
    })
    closing.release()
    await until({
      what: 'both messages to reach the worker',
      check: () => heardBy({
        worker,
        text: 'Then sweep the floor',
      }).length === 1,
    })
    const sentNow = worker.received.findIndex(input => input.includes('Lock the drawer first'))
    expect(sentNow).toBeGreaterThanOrEqual(0)
    expect(sentNow).toBeLessThan(worker.received.findIndex(input => input.includes('Then sweep the floor')))
  },
)

test(
  'Stop while a task\'s queue is handed over keeps the rest of it in the queue until the owner writes again',
  async () => {
    const titan = await othrys.titan()
    const key = 'harbour'
    const { worker } = await titan.startTask({ key })
    const { id } = await titan.task({ key })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    await sendToTask({
      titan,
      key,
      text: 'Moor the boats',
    })
    await until({
      what: 'the worker\'s turn to be held',
      check: () => heardBy({
        worker,
        text: 'Moor the boats',
      }).length === 1,
    })

    for (let crate = 1; crate <= QUEUED_CRATES; crate++) {
      await sendToTask({
        titan,
        key,
        text: `Unload crate ${crate}.`,
        queue: true,
      })
    }

    const page = await titan.page()
    const other = await titan.page()
    const stopped = Promise.withResolvers<Awaited<ReturnType<typeof page.send>>>()
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => {
        const handingOver = text.includes('Unload crate 1.')

        if (handingOver) {
          void page.send({
            name: 'task',
            args: [
              'stop',
              key,
            ],
          }).then(stopped.resolve)
        }

        return handingOver
      },
      hold: true,
    })
    let handingOver = true
    onTestFinished(() => {
      handingOver = false
    })

    const roundTripBetweenSaves = async () => {
      while (handingOver) {
        await nativeHome().run({
          fn: () => other.send({
            name: 'no such command',
            args: [],
          }),
        })
      }
    }

    const slowed = roundTripBetweenSaves()
    busy.release()
    expect(await stopped.promise).toMatchObject({ type: 'receipt' })
    const card = () => loadTitan({ titanId: titan.id }).state.cards[id]
    await until({
      what: 'the hand-over to end',
      check: () => !card()?.replies?.some(reply => reply.state === 'queued' && reply.worker?.session),
    })
    handingOver = false
    await slowed
    page.close()
    other.close()
    expect(heardBy({
      worker,
      text: 'Unload crate',
    })).toEqual([expect.stringContaining('Unload crate 1.')])
    expect(card()?.messageQueue?.held?.reason).toBe('stopped')
    const last = `Unload crate ${QUEUED_CRATES}.`

    await sendToTask({
      titan,
      key,
      text: 'Go on unloading',
    })
    await until({
      what: 'the rest to follow the owner\'s new message',
      check: () => heardBy({
        worker,
        text: last,
      }).length === 1,
    })
  },
)

test(
  'a queued message sent now to a paused task resumes it and reaches the worker once',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await titan.startTask({ key: 'oven' })
    const { id } = await titan.task({ key: 'oven' })
    const pause = () => loadTitan({ titanId: titan.id }).state.cards[id]?.pause
    const heard = () => othrys.claude.sessions
      .filter(session => session.cwd === folder)
      .flatMap(session => session.received)
      .filter(input => input.includes('Then bake the loaf'))
    await titan.owner({
      args: [
        'pause',
        '--task',
        'oven',
      ],
    })
    const waiting = await sendToTask({
      titan,
      key: 'oven',
      text: 'Then bake the loaf',
      queue: true,
    })
    expect(pause()).toBeTruthy()
    expect(heard()).toEqual([])

    await titan.owner({
      args: [
        'task',
        'queued',
        'oven',
        waiting,
        '--now',
      ],
    })
    expect(pause()).toBeFalsy()
    await until({
      what: 'the message sent now to reach the worker',
      check: () => heard().length === 1,
    })
  },
)

test(
  'a compaction that ends while Titan is paused ends its stop on Resume, so a message queued behind it reaches Titan',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Tidy the changelog' })
    await idle({ titan })
    const state = () => loadTitan({ titanId: titan.id }).state

    const compact = othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => compact.release())
    await titan.owner({
      args: [
        'send',
        '--text',
        '/compact',
      ],
    })
    await until({
      what: 'the compaction to stop Titan',
      check: () => state().titanOperation?.kind === 'compaction',
    })

    await titan.owner({ args: ['pause'] })
    await until({
      what: 'the compaction to end while Titan is paused',
      check: () => state().cards[TITAN_CARD]?.compaction?.operations
        .every(operation => operation.state !== 'running'),
    })
    expect(state().titanOperation?.kind).toBe('compaction')

    await queueMessage({
      titan,
      text: 'Then sort the entries by date',
    })
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the queued message to reach Titan after Resume',
      check: () => inputsWith({
        titan,
        text: 'Then sort the entries by date',
      }).length === 1,
    })
    expect(state().titanOperation).toBeUndefined()
  },
)

test(
  'a worker\'s failed turn holds its task\'s queue until the owner sends a queued message now',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await titan.startTask({ key: 'failing' })
    const heard = ({ text }: { text: string }) => othrys.claude.sessions
      .filter(session => session.cwd === folder)
      .flatMap(session => session.received)
      .filter(input => input.includes(text))
    const failing = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('This turn fails'),
      hold: true,
      claudeTurnError: 'API Error: 529 Overloaded',
    })
    await sendToTask({
      titan,
      key: 'failing',
      text: 'This turn fails',
    })
    await until({
      what: 'the turn to run',
      check: () => heard({ text: 'This turn fails' }).length === 1,
    })
    const behind = await sendToTask({
      titan,
      key: 'failing',
      text: 'Then sort the shelves',
      queue: true,
    })
    const { id } = await titan.task({ key: 'failing' })
    failing.release()
    const queue = await until({
      what: 'the failed turn to hold the queue',
      check: () => {
        const card = loadTitan({ titanId: titan.id }).state.cards[id]

        return card?.sessionActivity !== 'working' && card?.messageQueue
      },
    })
    expect(queue).toMatchObject({ held: { reason: 'failed' } })
    expect(heard({ text: 'Then sort the shelves' })).toEqual([])

    await titan.owner({
      args: [
        'task',
        'queued',
        'failing',
        behind,
        '--now',
      ],
    })
    await until({
      what: 'the message sent now to reach the worker',
      check: () => heard({ text: 'Then sort the shelves' }).length === 1,
    })
  },
)

test(
  'a task\'s queued message its worker refuses goes back to the queue with its text, held until the owner sends it now',
  async () => {
    const titan = await othrys.titan()
    const { folder } = await titan.startTask({
      key: 'kiln',
      harness: 'codex',
    })
    const { id } = await titan.task({ key: 'kiln' })
    const card = () => loadTitan({ titanId: titan.id }).state.cards[id]
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Fire the kiln'),
      refuse: true,
    })
    const message = (await titan.owner({
      args: [
        'task',
        'send',
        'kiln',
        '--harness',
        'codex',
        '--text',
        'Fire the kiln',
        '--queue',
      ],
    })).reply as string
    await until({
      what: 'the refused message to come back to the task\'s queue',
      check: () => card()?.messageQueue?.held?.reason === 'failed',
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'kiln',
        message,
        '--text',
        'Fire the kiln slowly',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'kiln',
        message,
        '--now',
      ],
    })
    await until({
      what: 'the edited message to reach the worker',
      check: () => othrys.codex.sessions.filter(session => session.cwd === folder)
        .flatMap(session => session.received)
        .filter(input => input.includes('Fire the kiln slowly')).length === 1,
    })
  },
)

test(
  'a queued message whose hand-over a restart cuts before Titan takes it arrives once afterwards',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    const heard = () => othrys.codex.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
      .flatMap(session => session.received)
      .filter(input => input.includes('Plan the garden'))
    const start = othrys.codex.holdStart({ titan: true })
    await queueMessage({
      titan,
      text: 'Plan the garden',
    })
    await until({
      what: 'Titan\'s start to be held',
      check: () => start.entered(),
    })
    await othrys.restart({
      restored: titan,
      whileStopped: () => start.release(),
    })
    await until({
      what: 'the cut message to reach Titan',
      check: () => heard().length > 0,
    })
    await idle({ titan })
    expect(heard()).toHaveLength(1)
  },
)

// An open page that follows one conversation, and what a page opened later reads of it.
const chatPages = async ({
  titan,
  card,
  among,
}: {
  titan: Titan
  card: string
  among: string[]
}) => {
  const received = createThreadReceiver()

  const texts = ({ thread }: { thread: ThreadPage | null }) =>
    (thread?.conversation?.entries ?? thread?.entries ?? [])
      .map(entry => entry.text).filter(text => among.includes(text))

  const open = async () => {
    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: ({ message }) => {
        received.receive({ message })
      },
    })
    onTestFinished(() => page.close())
    const { thread } = await page.send({
      name: 'thread',
      args: [card],
    }) as unknown as { thread: ThreadPage }

    return texts({ thread })
  }

  await open()

  return {
    live: () => texts({ thread: received.read({ card }) }),
    open,
  }
}

test(
  'queued messages that go out together show in the order Titan got them, on an open page, on a new one and after a restart',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Open the bakery' })
    await idle({ titan })
    const sentOrder = [
      'Order more flour',
      'Bake the rye',
      'Slice the loaves',
    ]
    const pages = await chatPages({
      titan,
      card: TITAN_CARD,
      among: sentOrder,
    })
    const busy = busyTurn({
      titan,
      text: 'Heat the oven',
    })
    await titan.chat({ text: 'Heat the oven' })
    const rye = await queueMessage({
      titan,
      text: 'Bake the rye',
      id: `${titan.id}-c`,
    })
    await queueMessage({
      titan,
      text: 'Slice the loaves',
      id: `${titan.id}-b`,
    })
    const flour = await queueMessage({
      titan,
      text: 'Order more flour',
      id: `${titan.id}-a-last`,
    })
    await titan.owner({
      args: [
        'titan',
        'queue',
        flour,
        '--before',
        rye,
      ],
    })

    busy.release()
    const together = await until({
      what: 'the queued messages to reach Titan',
      check: () => titanInputs({ titan })
        .find(input => sentOrder.every(text => input.includes(text))),
    })
    expect(sentOrder.toSorted((
      first,
      second,
    ) => together.indexOf(first) - together.indexOf(second))).toEqual(sentOrder)
    await idle({ titan })
    await until({
      what: 'the open page to show the messages in the order they were sent',
      check: () => pages.live().join() === sentOrder.join(),
    })
    expect(await pages.open()).toEqual(sentOrder)

    await othrys.restart({ restored: titan })
    expect(await pages.open()).toEqual(sentOrder)
  },
)

test(
  'queued messages a worker gets in the same moment show in that order, on an open page and a new one',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'orchard' })
    const { id } = await titan.task({ key: 'orchard' })
    const sentOrder = [
      'Prune the pears',
      'Pick the apples',
    ]
    const pages = await chatPages({
      titan,
      card: id,
      among: sentOrder,
    })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    await sendToTask({
      titan,
      key: 'orchard',
      text: 'Water the trees',
    })
    await until({
      what: 'the worker\'s turn to be held',
      check: () => heardBy({
        worker,
        text: 'Water the trees',
      }).length === 1,
    })
    const apples = await sendToTask({
      titan,
      key: 'orchard',
      text: 'Pick the apples',
      queue: true,
    })
    const pears = await sendToTask({
      titan,
      key: 'orchard',
      text: 'Prune the pears',
      queue: true,
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        'orchard',
        pears,
        '--before',
        apples,
      ],
    })

    const clock = useFakeClock({
      now: '2099-01-01T08:00:00Z',
      dateOnly: true,
    })
    busy.release()
    await until({
      what: 'the queued messages to reach the worker',
      check: () => {
        clock.advance({ ms: 10 })

        return sentOrder.every(text => heardBy({
          worker,
          text,
        }).length === 1)
      },
    })
    const order = sentOrder.map(text => worker.received.findIndex(input => input.includes(text)))
    expect(order[0]).toBeLessThan(order[1]!)
    await until({
      what: 'the open page to show the messages in the order they were sent',
      check: () => pages.live().join() === sentOrder.join(),
    })
    expect(await pages.open()).toEqual(sentOrder)
  },
)
