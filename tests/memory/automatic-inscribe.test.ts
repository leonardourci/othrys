// Runs for: apps/server/agents, apps/server/chat, apps/server/diagnostics, apps/server/memory, apps/server/messages, apps/server/titan, apps/server/workers
// Holds: automatic Titan passes, owner priority, failure, timeout, native compaction and restart recovery.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { titanDir } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'

const AUTOMATIC_ASK = 'Othrys is saving this Titan before automatic compaction'
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const stateOf = ({ titan }: { titan: Titan }) => loadTitan({ titanId: titan.id }).state
const passes = ({ titan }: { titan: Titan }) => stateOf({ titan }).historyMilestones?.filter(item =>
  item.kind === 'inscribe' && item.id.startsWith('inscribe:auto:')) ?? []
const compactions = ({ titan }: { titan: Titan }) =>
  stateOf({ titan }).cards.$titan?.compaction?.operations ?? []

const checkpointPath = ({ titan }: { titan: Titan }) => join(
  titanDir({ titanId: titan.id }),
  'automatic-inscribe.json',
)

const savedCheckpoint = ({ titan }: { titan: Titan }) => JSON.parse(readFileSync(
  checkpointPath({ titan }),
  'utf8',
))

const titanHeard = ({ titan }: { titan: Titan }) => othrys.claude.sessions
  .filter(({ env }) => env.OTHRYS_TITAN === titan.id && env.OTHRYS_ACTOR === 'titan')
  .flatMap(session => session.received)

const idle = async ({ titan }: { titan: Titan }) => await until({
  what: 'Titan to finish the turn',
  check: () => {
    const chat = othrys.home().scopes[titan.id]?.queue?.chat

    return chat !== undefined && !chat.working
  },
})

const done = async ({ titan }: { titan: Titan }) => await until({
  what: 'automatic inscribe and compaction to settle',
  check: () => {
    const pass = passes({ titan }).at(-1)
    const compacted = compactions({ titan }).some(operation => operation.id === pass?.parent
      && operation.state !== 'running')
    const queue = othrys.home().scopes[titan.id]?.queue?.chat

    return pass !== undefined && pass.state !== 'started' && compacted && queue
      && !queue.working && !queue.holding
  },
})

const compactNext = ({ titan }: { titan: Titan }) => othrys.claude.plan({
  titan: titan.id,
  text: '/compact',
  compacting: true,
  compactTo: 100,
})

const holdPass = ({
  titan,
  harness = 'claude',
}: {
  titan: Titan
  harness?: 'claude' | 'codex' | 'pi'
}) => othrys[harness].plan({
  titan: titan.id,
  match: ({ text }) => text.includes(AUTOMATIC_ASK),
  hold: true,
  folds: true,
  reply: 'NO_REPLY',
})

const awaitPass = async ({
  titan,
  session,
}: {
  titan: Titan
  session: AgentSession
}) => await until({
  what: 'automatic inscribe request to reach the native session',
  check: () => {
    const received = session.received.some(text => text.includes(AUTOMATIC_ASK))

    return received && passes({ titan }).at(-1)
  },
})

const finish = async ({ titan }: { titan: Titan }) => {
  const pass = passes({ titan }).at(-1)!

  return await titan.owner({
    args: [
      'titan',
      'inscribe',
      'finish',
      '--key',
      pass.id,
      '--through',
      String(pass.through),
    ],
  })
}

test(
  'a short Titan session and a full worker never start an automatic inscribe pass',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'A short conversation' })
    await idle({ titan })
    const { worker } = await titan.startTask({ key: 'full-worker' })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Fill only the worker'),
      window: Math.floor(othrys.claude.context.used / 0.9),
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'full-worker',
        '--text',
        'Fill only the worker',
      ],
    })
    await until({
      what: 'the full worker to answer',
      check: () => worker.received.some(text => text.includes('Fill only the worker'))
    && worker.answered === worker.received.length,
    })
    await titan.chat({ text: 'Continue the short conversation' })
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(0)
    expect([
      ...session.received,
      ...worker.received,
    ].some(text => text.includes(AUTOMATIC_ASK))).toBe(false)
  },
)

test(
  'an automatic checkpoint write failure cannot prevent a finished worker from closing',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'cleanup-after-save-error',
      harness: 'codex',
    })
    const workerTurn = othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep this worker turn open'),
      hold: true,
    })
    onTestFinished(() => workerTurn.release())
    await titan.owner({
      args: [
        'send',
        '--task',
        'cleanup-after-save-error',
        '--text',
        'Keep this worker turn open',
      ],
    })
    await until({
      what: 'the worker to take its held turn',
      check: () => worker.received.some(text => text.includes('Keep this worker turn open')),
    })
    const automatic = holdPass({ titan })
    onTestFinished(() => automatic.release())
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the checkpoint write fails',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before the checkpoint write fails' })
    await awaitPass({
      titan,
      session,
    })
    const path = checkpointPath({ titan })
    await until({
      what: 'the delivered pass to be checkpointed',
      check: () => savedCheckpoint({ titan }).filling.runningSince,
    })
    await flushLogs()
    const errors = () => logFiles().flatMap(file => readFileSync(
      file.path,
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line)))
      .filter(line => line.error?.code === 'EISDIR')
    const previous = new Set(errors().map(line => line.operationId))
    rmSync(path)
    mkdirSync(path)

    const restore = () => {
      if (existsSync(path) && statSync(path).isDirectory()) {
        rmSync(
          path,
          { recursive: true },
        )
      }
    }

    onTestFinished(restore)
    await session.die!({ code: 1 })
    await until({
      what: 'the stopped session to leave a failed pass and a checkpoint write error',
      check: async () => {
        await flushLogs()

        return session.closed && passes({ titan }).at(-1)?.state === 'failed'
          && errors().some(line => !previous.has(line.operationId))
      },
    })
    expect(worker.closed).toBe(false)
    await titan.owner({
      args: [
        'outcome',
        'cleanup-after-save-error',
        'done',
        '--note',
        'The owner closed this task',
      ],
    })
    await until({
      what: 'the finished worker to close despite the automatic error',
      check: () => worker.closed,
    })
    expect(statSync(path).isDirectory()).toBe(true)
    expect(compactions({ titan })).toHaveLength(0)
    restore()
    const page = await titan.page()
    onTestFinished(() => page.close())
    await page.send({
      name: 'task',
      args: [
        'show',
        'cleanup-after-save-error',
      ],
    })
    await done({ titan })
    expect(compactions({ titan }).map(operation => operation.state)).toEqual(['done'])
    expect(passes({ titan })).toHaveLength(1)
  },
)

test(
  'a full Titan inscribes between turns, gives queued owner messages priority and accepts one arriving during its pass',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'An early lasting project preference' })
    await idle({ titan })
    const high = othrys.claude.plan({
      titan: titan.id,
      text: 'Fill this Titan',
      hold: true,
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const held = holdPass({ titan })
    compactNext({ titan })
    await titan.chat({ text: 'Fill this Titan' })
    await until({
      what: 'the long turn to start',
      check: () => session.received.some(text => text.includes('Fill this Titan')),
    })
    expect(passes({ titan })).toHaveLength(0)
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Read this owner message first',
        '--queue',
      ],
    })
    high.release()
    await awaitPass({
      titan,
      session,
    })
    const ownerIndex = session.received.findIndex(text => text.includes('Read this owner message first'))
    const passIndex = session.received.findIndex(text => text.includes(AUTOMATIC_ASK))
    expect(ownerIndex).toBeGreaterThanOrEqual(0)
    expect(ownerIndex).toBeLessThan(passIndex)
    expect(compactions({ titan })).toHaveLength(0)
    await titan.owner({
      args: [
        'send',
        '--text',
        'This owner input joins the running pass',
      ],
    })
    await until({
      what: 'the owner input to join while the pass is still held',
      check: () =>
        session.received.some(text => text.includes('This owner input joins the running pass')),
    })
    await finish({ titan })
    held.release()
    await done({ titan })
    expect(passes({ titan })).toHaveLength(1)
    expect(passes({ titan })[0].state).toBe('finished')
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
    const dividers = stateOf({ titan }).titanMessages?.filter(message => message.kind === 'divider') ?? []
    expect(dividers.filter(message => message.text === 'Inscribed and compacted')).toHaveLength(1)
    expect(dividers.some(message => message.text === 'Inscribed')).toBe(false)
    othrys.claude.plan({
      text: 'A short message after compaction',
      window: othrys.claude.context.window,
    })
    await titan.chat({ text: 'A short message after compaction' })
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(1)
  },
)

test(
  'owner messages whose keys look automatic still join a running turn and can fill the Titan',
  async () => {
    const titan = await othrys.titan()
    const long = othrys.claude.plan({
      titan: titan.id,
      text: 'Start a long turn',
      hold: true,
      folds: true,
    })
    const session = await titan.chat({ text: 'Start a long turn' })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Join despite the automatic-looking key',
        '--idempotency-key',
        'inscribe:auto:owner-join',
      ],
    })
    await until({
      what: 'the owner message to join while the turn is still held',
      check: () => session.received.some(text => text.includes('Join despite the automatic-looking key')),
    })
    long.release()
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(0)
    const held = holdPass({ titan })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill despite the automatic-looking key',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'Fill despite the automatic-looking key',
        '--idempotency-key',
        'inscribe:auto:owner-fill',
      ],
    })
    await awaitPass({
      titan,
      session,
    })
    await finish({ titan })
    held.release()
    await done({ titan })
    expect(passes({ titan })).toHaveLength(1)
  },
)

test(
  'an /inscribe-compact sent while the Titan fills runs its own pass and compaction without an automatic pass',
  async () => {
    const titan = await othrys.titan()
    const commandAsk = 'the owner sent /inscribe-compact'
    const filling = othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the owner compacts',
      hold: true,
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const saving = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(commandAsk),
      hold: true,
    })
    compactNext({ titan })
    const session = await titan.chat({ text: 'Fill before the owner compacts' })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        '/inscribe-compact',
      ],
    })
    filling.release()
    await until({
      what: 'the owner\'s inscribe request to reach the native session',
      check: () => session.received.some(text => text.includes(commandAsk)),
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
    saving.release()
    await until({
      what: 'the owner\'s compaction to finish',
      check: () => compactions({ titan }).some(operation => operation.state === 'done'),
    })
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(0)
    expect(compactions({ titan })).toHaveLength(1)
  },
)

test(
  'an /inscribe-compact waiting behind an automatic pass that ends unfinished runs its own pass and compacts once',
  async () => {
    const titan = await othrys.titan()
    const commandAsk = 'the owner sent /inscribe-compact'
    await titan.chat({ text: 'Before the saved sweep' })
    await idle({ titan })
    const previous = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    compactNext({ titan })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(previous.through),
      ],
    })
    await until({
      what: 'the seed save to compact',
      check: () => compactions({ titan })[0]?.state === 'done',
    })
    await idle({ titan })
    const held = holdPass({ titan })
    const saving = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(commandAsk),
      hold: true,
    })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the owner command waits',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before the owner command waits' })
    await awaitPass({
      titan,
      session,
    })
    const automatic = passes({ titan })[0]
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        '/inscribe-compact',
      ],
    })
    await until({
      what: 'the owner command to wait behind the automatic turn',
      check: () => othrys.home().scopes[titan.id]?.queue?.chat?.compactInputs
        .some(input => input.text === '/inscribe-compact'),
    })
    held.release()
    await until({
      what: 'the owner\'s inscribe request to reach the native session',
      check: () => session.received.some(text => text.includes(commandAsk)),
    })
    expect(passes({ titan })[0].state).toBe('started')
    const manual = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(manual.milestone).not.toBe(automatic.id)
    expect(manual.after).toBe(previous.through)
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(manual.through),
      ],
    })
    saving.release()

    try {
      await until({
        what: 'the owner pass and sole compaction to finish after the automatic pass fails',
        check: () => {
          const state = stateOf({ titan })
          const automaticPass = state.historyMilestones?.find(item => item.id === automatic.id)
          const manualPass = state.historyMilestones?.find(item => item.id === manual.milestone)
          const operations = compactions({ titan }).slice(1)
          const passesEnded = automaticPass?.state === 'failed' && manualPass?.state === 'finished'
          const compactedOnce = operations.length === 1 && operations[0]?.state === 'done'
          const operationId = operations[0]?.id
          const chat = othrys.home().scopes[titan.id]?.queue?.chat
          const queueSettled = chat !== undefined && !chat.working && !chat.holding
          const pageCompacted = chat?.compactOperations.some(operation =>
            operation.id === operationId && operation.trigger === 'manual' && operation.state === 'done')

          return passesEnded && compactedOnce && queueSettled && pageCompacted
        },
      })
    } catch (error) {
      const health = await titan.owner({
        args: [
          'debug',
          'health',
        ],
      })
      const state = stateOf({ titan })
      const chat = othrys.home().scopes[titan.id]?.queue?.chat
      const hasCheckpoint = existsSync(checkpointPath({ titan }))

      throw new Error(
        JSON.stringify({
          automatic: state.historyMilestones?.find(item => item.id === automatic.id),
          manual: state.historyMilestones?.find(item => item.id === manual.milestone),
          operations: compactions({ titan }),
          activity: state.cards.$titan?.sessionActivity,
          native: health.native,
          recovery: health.recovery,
          gates: {
            ownerQueue: state.messageQueue,
            status: state.titanStatus,
            operation: state.titanOperation,
            pause: state.pause,
            cardPause: state.cards.$titan?.pause,
            accountWaits: state.accountWaits,
            accountTries: state.accountTries,
          },
          queue: chat && {
            working: chat.working,
            holding: chat.holding,
            held: chat.held,
            compactInputs: chat.compactInputs,
            compactOperations: chat.compactOperations,
          },
          checkpoint: hasCheckpoint ? savedCheckpoint({ titan }) : undefined,
        }),
        { cause: error },
      )
    }

    const state = stateOf({ titan })
    expect(state.historyMilestones?.find(item => item.id === manual.milestone)?.state).toBe('finished')
    expect(state.titanMessages?.findLast(message => message.text === '/inscribe-compact')?.failure).toBeUndefined()
    expect(passes({ titan })).toMatchObject([
      {
        id: automatic.id,
        state: 'failed',
      },
    ])
    expect(compactions({ titan }).map(operation => operation.state)).toEqual([
      'done',
      'done',
    ])
    expect(session.received.filter(text => text === '/compact')).toHaveLength(2)
    expect(othrys.home().scopes[titan.id]?.queue?.chat?.compactOperations.slice(1)).toMatchObject([
      {
        trigger: 'manual',
        state: 'done',
      },
    ])
    const next = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(next.after).toBe(manual.through)
  },
)

const restartWithFilling = async ({
  titan,
  id,
  phase,
}: {
  titan: Titan
  id: string
  phase: 'inscribe' | 'compact'
}) => {
  const path = checkpointPath({ titan })
  await until({
    what: 'the checkpoint of the native session',
    check: () => existsSync(path),
  })
  await othrys.restart({
    restored: titan,
    whileStopped: () => {
      const checkpoint = savedCheckpoint({ titan })
      writeFileSync(
        path,
        JSON.stringify({
          ...checkpoint,
          compaction: undefined,
          armed: false,
          filling: {
            id,
            phase,
            ask: `${id}:ask`,
            compact: `${id}:compact`,
          },
        }),
      )
    },
  })
}

test(
  'a compaction request already delivered twice without starting is still requested after a restart',
  async () => {
    const titan = await othrys.titan()
    const id = 'inscribe:auto:delivered-twice'

    for (const key of [
      `${id}:compact`,
      `${id}:compact:compact`,
    ]) {
      await titan.owner({
        args: [
          'send',
          '--text',
          `A message that uses the delivery of ${key}`,
          '--idempotency-key',
          key,
        ],
      })
      await until({
        what: 'the message to be delivered',
        check: () => {
          const sent = stateOf({ titan }).titanMessages?.find(message => message.id === key)

          return sent?.received
        },
      })
      await idle({ titan })
    }

    compactNext({ titan })
    await restartWithFilling({
      titan,
      id,
      phase: 'compact',
    })
    await until({
      what: 'the compaction to finish',
      check: () => compactions({ titan }).some(operation => operation.state === 'done'),
    })
    expect(compactions({ titan })).toHaveLength(1)
  },
)

test(
  'a stop between saving the checkpoint and recording its pass still compacts after the restart',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Before the stop' })
    await idle({ titan })
    const id = 'inscribe:auto:unrecorded'
    compactNext({ titan })
    await restartWithFilling({
      titan,
      id,
      phase: 'inscribe',
    })
    await done({ titan })
    expect(passes({ titan })).toMatchObject([
      {
        id,
        state: 'failed',
      },
    ])
    expect(compactions({ titan }).map(operation => operation.state)).toEqual(['done'])
  },
)

test(
  'a native compaction the checkpoint missed before a restart gets no second pass once the session reopens',
  async () => {
    const titan = await othrys.titan()
    const held = holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Native compaction before the restart',
      compacting: true,
      compactTo: 100,
    })
    const session = await titan.chat({ text: 'Native compaction before the restart' })
    await awaitPass({
      titan,
      session,
    })
    await finish({ titan })
    held.release()
    await done({ titan })
    const { id } = passes({ titan })[0]
    await restartWithFilling({
      titan,
      id,
      phase: 'compact',
    })
    await until({
      what: 'the filling to end without its native session',
      check: () => savedCheckpoint({ titan }).filling.phase === 'done',
    })
    await titan.chat({ text: 'Reopen the session' })
    await idle({ titan })
    await titan.chat({ text: 'Continue in the reopened session' })
    await idle({ titan })
    expect(passes({ titan }).map(pass => pass.id)).toEqual([id])
    expect(compactions({ titan })).toHaveLength(1)
  },
)

test.each([
  { ending: 'fail' },
  { ending: 'unfinished' },
])(
  'an automatic pass that is $ending still compacts and preserves the successful sweep position',
  async ({ ending }) => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Initial short turn' })
    await idle({ titan })
    const previous = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
        '--key',
        `saved-${ending}`,
      ],
    })
    compactNext({ titan })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--key',
        `saved-${ending}`,
        '--through',
        String(previous.through),
      ],
    })
    await until({
      what: 'the seed save to compact',
      check: () => compactions({ titan })[0]?.state === 'done',
    })
    await idle({ titan })
    const held = holdPass({ titan })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill for failure',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill for failure' })
    await awaitPass({
      titan,
      session,
    })
    const request = session.received.find(text => text.includes(AUTOMATIC_ASK))
    const requestedKey = request?.match(/titan inscribe start .*--key (\S+)/)?.[1]
    const pass = passes({ titan })[0]
    const bounds = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
        '--key',
        String(requestedKey),
      ],
    })
    expect(bounds).toMatchObject({
      milestone: pass.id,
      after: previous.through,
      through: pass.through,
    })
    expect(passes({ titan })).toHaveLength(1)

    if (ending === 'fail') {
      await titan.owner({
        args: [
          'titan',
          'inscribe',
          'fail',
          '--key',
          passes({ titan })[0].id,
          '--error',
          'Synthetic save failure',
        ],
      })
    }

    held.release()
    await done({ titan })
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(2)
    expect(passes({ titan })[0].state).toBe('failed')
    const next = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(next.after).toBe(previous.through)
  },
)

test(
  'an expired automatic pass is interrupted and still compacts without advancing its sweep',
  async () => {
    const clock = useFakeClock({
      dateOnly: true,
      now: '2026-01-10T12:00:00Z',
    })
    const titan = await othrys.titan()
    holdPass({ titan })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill for deadline',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill for deadline' })
    await awaitPass({
      titan,
      session,
    })
    clock.set({ at: '2026-01-10T12:11:00Z' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'A separate task',
        '--brief',
        'Synthetic task',
      ],
    })
    await done({ titan })
    expect(passes({ titan })[0]).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('deadline'),
    })
    expect(session.interrupts).toBeGreaterThan(0)
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
  },
)

test(
  'a native auto-compaction in a long turn gets one pass afterwards and no second compaction',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Before the long turn' })
    await idle({ titan })
    const held = holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Native compaction first',
      compacting: true,
      compactTo: 100,
    })
    const session = await titan.chat({ text: 'Native compaction first' })
    await awaitPass({
      titan,
      session,
    })
    const page = await titan.page()
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    await until({
      what: 'the native compaction milestone to be durably readable before the pass finishes',
      check: async () => {
        const chat = await titan.owner({
          args: [
            'titan',
            'chat',
            '--kinds',
            'milestone',
          ],
        }) as { lines: string[] }

        return chat.lines.some(line => line.endsWith(' Compacted'))
      },
    })
    await finish({ titan })
    held.release()
    await done({ titan })
    await titan.chat({ text: 'Continue after native compaction' })
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(1)
    expect(compactions({ titan })).toHaveLength(1)
    const chat = await titan.owner({
      args: [
        'titan',
        'chat',
        '--kinds',
        'milestone',
      ],
    }) as { lines: string[] }
    expect(chat.lines.filter(line => line.endsWith(' Inscribed and compacted'))).toHaveLength(1)
    expect(othrys.home().scopes[titan.id]?.queue?.chat?.compactOperations).toEqual([])
    expect(stateOf({ titan }).titanMessages?.filter(message => message.text === 'Inscribed and compacted')).toHaveLength(1)
    page.close()

    const successful = passes({ titan })[0]
    holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Native compaction before the session exits',
      compacting: true,
      compactTo: 100,
    })
    await titan.chat({ text: 'Native compaction before the session exits' })
    await until({
      what: 'a second automatic pass after another native compaction',
      check: () => passes({ titan }).length === 2
        && session.received.filter(text => text.includes(AUTOMATIC_ASK)).length === 2,
    })
    await session.die!()
    await done({ titan })
    expect(passes({ titan })[1].state).toBe('failed')
    expect(compactions({ titan }).map(operation => operation.state)).toEqual([
      'done',
      'done',
    ])
    expect(session.received.filter(text => text === '/compact')).toHaveLength(0)
    const next = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(next.after).toBe(successful.through)
  },
)

test(
  'an automatic pass the owner joined goes on after an outside stop, before the compaction',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'stopped-with-titan' })
    holdPass({ titan })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the outside stop',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before the outside stop' })
    await awaitPass({
      titan,
      session,
    })
    const question = 'Answer this even after the stop'
    await titan.owner({
      args: [
        'send',
        '--text',
        question,
      ],
    })
    await until({
      what: 'the owner input to join the held pass',
      check: () => session.received.some(text => text.includes(question)),
    })
    await Promise.all([
      session.die!(),
      worker.die!(),
    ])
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'A change while Titan is stopped',
        '--brief',
        'Synthetic task',
      ],
    })
    await until({
      what: 'the compaction to finish',
      check: () => compactions({ titan }).some(operation => operation.state === 'done'),
    })
    await done({ titan })

    const inputs = titanHeard({ titan })
    const resumed = inputs.findIndex(text => text.includes('Something outside Othrys cut your last turn'))
    expect(resumed).toBeGreaterThanOrEqual(0)
    expect(resumed).toBeLessThan(inputs.indexOf('/compact'))
    expect(passes({ titan }).map(pass => pass.state)).toEqual(['failed'])
    expect(compactions({ titan })).toHaveLength(1)
  },
)

test(
  'a restart during an automatic pass closes or continues that same filling and still compacts once',
  async () => {
    const titan = await othrys.titan()
    holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before restart',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before restart' })
    await awaitPass({
      titan,
      session,
    })
    const id = passes({ titan })[0].id
    compactNext({ titan })
    await othrys.restart({ restored: titan })
    await done({ titan })
    expect(passes({ titan }).map(pass => pass.id)).toEqual([id])
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
    await othrys.restart({ restored: titan })
    othrys.claude.plan({
      text: 'No repeated pass after another restart',
      window: othrys.claude.context.window,
    })
    await titan.chat({ text: 'No repeated pass after another restart' })
    await idle({ titan })
    expect(passes({ titan }).map(pass => pass.id)).toEqual([id])
  },
)

test(
  'an automatic compaction that a restart cuts is requested once more without another pass, after the owner message that waited',
  async () => {
    const titan = await othrys.titan()
    const heard = () => titanHeard({ titan })
    const held = holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the cut compaction',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before the cut compaction' })
    await awaitPass({
      titan,
      session,
    })
    await finish({ titan })
    held.release()
    await until({
      what: 'the automatic compaction to run in the native session',
      check: () => session.received.includes('/compact')
        && compactions({ titan }).some(operation => operation.state === 'running'),
    })
    const waiting = 'Sent while the compaction runs'
    await titan.owner({
      args: [
        'send',
        '--text',
        waiting,
      ],
    })
    compactNext({ titan })
    await othrys.restart({ restored: titan })
    await until({
      what: 'the compaction requested again to finish',
      check: () => compactions({ titan }).some(operation => operation.state === 'done'),
    })
    await idle({ titan })

    const inputs = heard()
    const ownerIndex = inputs.findIndex(text => text.includes(waiting))
    expect(ownerIndex).toBeGreaterThan(inputs.indexOf('/compact'))
    expect(ownerIndex).toBeLessThan(inputs.lastIndexOf('/compact'))
    expect(compactions({ titan }).map(operation => operation.state)).toEqual([
      'failed',
      'done',
    ])
    expect(stateOf({ titan }).titanMessages?.filter(message => message.kind === 'divider')).toHaveLength(1)
    expect(stateOf({ titan }).titanMessages?.filter(message => message.text === 'Inscribed and compacted')).toHaveLength(1)
    expect(othrys.home().scopes[titan.id]?.queue?.chat?.compactOperations).toEqual([])

    await othrys.restart({ restored: titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Continue after the second restart',
      window: othrys.claude.context.window,
    })
    await titan.chat({ text: 'Continue after the second restart' })
    await idle({ titan })
    expect(heard().filter(text => text.includes(AUTOMATIC_ASK))).toHaveLength(1)
    expect(heard().filter(text => text === '/compact')).toHaveLength(2)
    expect(compactions({ titan })).toHaveLength(2)
    expect(passes({ titan }).map(pass => pass.state)).toEqual(['finished'])
  },
)

test(
  'an automatic compaction cut by a restart and then failed by its session ending is not requested a third time',
  async () => {
    const titan = await othrys.titan()
    const heard = () => titanHeard({ titan })
    const held = holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the failing retry',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before the failing retry' })
    await awaitPass({
      titan,
      session,
    })
    await finish({ titan })
    held.release()
    await until({
      what: 'the first automatic compaction to run in the native session',
      check: () => session.received.includes('/compact')
        && compactions({ titan }).some(operation => operation.state === 'running'),
    })
    const waiting = 'Sent while the first compaction runs'
    await titan.owner({
      args: [
        'send',
        '--text',
        waiting,
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    await othrys.restart({ restored: titan })
    await until({
      what: 'the retried compaction to run in a native session',
      check: () => heard().filter(text => text === '/compact').length === 2
        && compactions({ titan }).at(-1)?.state === 'running',
    })
    const retried = othrys.claude.sessions.filter(({ env }) => env.OTHRYS_TITAN === titan.id
      && env.OTHRYS_ACTOR === 'titan').at(-1)!
    const checkpoint = readFileSync(
      checkpointPath({ titan }),
      'utf8',
    )
    await retried.die!({ code: 1 })
    await until({
      what: 'the failed retry turn to finish or an unexpected compaction to start',
      check: () => {
        const card = stateOf({ titan }).cards.$titan
        const operations = card?.compaction?.operations ?? []

        if (operations.length > 2) {
          return true
        }

        const activity = card?.sessionActivity ?? card?.activity

        return retried.closed && operations.length === 2
          && operations.every(operation => operation.state === 'failed')
          && activity !== 'working'
      },
    })
    expect(compactions({ titan })).toHaveLength(2)
    await othrys.restart({
      restored: titan,
      whileStopped: () => writeFileSync(
        checkpointPath({ titan }),
        checkpoint,
      ),
    })
    await until({
      what: 'the failed retry to settle from its earlier checkpoint',
      check: () => savedCheckpoint({ titan }).filling.phase === 'done'
        || compactions({ titan }).length > 2,
    })
    expect(compactions({ titan }).map(operation => operation.state)).toEqual([
      'failed',
      'failed',
    ])
    expect(savedCheckpoint({ titan }).filling.phase).toBe('done')
    othrys.claude.plan({
      titan: titan.id,
      text: 'Continue after the failed retry',
      window: othrys.claude.context.window,
    })
    await titan.chat({ text: 'Continue after the failed retry' })
    await idle({ titan })

    const inputs = heard()
    const ownerIndex = inputs.findIndex(text => text.includes(waiting))
    expect(ownerIndex).toBeGreaterThan(inputs.indexOf('/compact'))
    expect(ownerIndex).toBeLessThan(inputs.lastIndexOf('/compact'))
    expect(inputs.filter(text => text.includes(AUTOMATIC_ASK))).toHaveLength(1)
    expect(inputs.filter(text => text === '/compact')).toHaveLength(2)
    expect(compactions({ titan }).map(operation => operation.state)).toEqual([
      'failed',
      'failed',
    ])
    expect(passes({ titan }).map(pass => pass.state)).toEqual(['finished'])
  },
)

test(
  'the same native session fills twice and a compaction that leaves it full does not loop',
  async () => {
    const titan = await othrys.titan()
    const window = Math.floor(othrys.claude.context.used / 0.86)
    const first = holdPass({ titan })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'First filling',
      window,
    })
    const session = await titan.chat({ text: 'First filling' })
    await awaitPass({
      titan,
      session,
    })
    await finish({ titan })
    first.release()
    await done({ titan })
    const second = holdPass({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: othrys.claude.context.used,
    })
    await titan.chat({ text: 'Second filling immediately after compaction' })
    await until({
      what: 'one new automatic request for the second filling',
      check: () => session.received.filter(text => text.includes(AUTOMATIC_ASK)).length === 2
      && passes({ titan }).length === 2,
    })
    await finish({ titan })
    second.release()
    await done({ titan })
    await titan.chat({ text: 'Still full after the second compact' })
    await idle({ titan })
    await othrys.restart({ restored: titan })
    othrys.claude.plan({
      text: 'Still full after restart',
      window,
    })
    await titan.chat({ text: 'Still full after restart' })
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(2)
    expect(new Set(passes({ titan }).map(pass => pass.id)).size).toBe(2)
    expect(compactions({ titan })).toHaveLength(2)
  },
)

test.each([
  { harness: 'codex' as const },
  { harness: 'pi' as const },
])(
  '$harness inscribes and compacts from its own reported window',
  async ({ harness }) => {
    const titan = await othrys.titan()

    if (harness === 'pi') {
      await titan.owner({
        args: [
          'account',
          'set',
          'pi:test',
          '--provider',
          'pi',
          '--folder',
          process.env.PI_CODING_AGENT_DIR!,
        ],
      })
    }

    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness })],
    })
    page.close()
    const held = holdPass({
      titan,
      harness,
    })

    if (harness === 'codex') {
      othrys.codex.plan({
        text: '/compact',
        compactTo: 100,
      })
      othrys.codex.plan({
        text: 'Fill the native window',
        window: Math.floor(othrys.codex.context.used / 0.86),
      })
    } else {
      othrys.pi.plan({
        text: 'Fill the native window',
        window: 17,
      })
    }

    const session = await titan.chat({ text: 'Fill the native window' })
    await awaitPass({
      titan,
      session,
    })
    await finish({ titan })
    held.release()
    await done({ titan })
    expect(passes({ titan })).toHaveLength(1)
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
    expect(stateOf({ titan }).titanMessages?.filter(message => message.text === 'Inscribed and compacted')).toHaveLength(1)
  },
)

test(
  'a native refusal of the automatic request still reopens the session for compaction',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(AUTOMATIC_ASK),
      refuse: true,
    })
    othrys.codex.plan({
      text: '/compact',
      compactTo: 100,
    })
    othrys.codex.plan({
      text: 'Fill before refusing the pass',
      window: Math.floor(othrys.codex.context.used / 0.86),
    })
    await titan.chat({ text: 'Fill before refusing the pass' })
    await done({ titan })
    expect(passes({ titan })).toHaveLength(1)
    expect(passes({ titan })[0].state).toBe('failed')
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
  },
)

test(
  'an expired pass preserves an owner turn that joined it and compacts after that turn ends',
  async () => {
    const clock = useFakeClock({
      dateOnly: true,
      now: '2026-01-11T12:00:00Z',
    })
    const titan = await othrys.titan()
    const held = holdPass({ titan })
    compactNext({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill before the owner joins',
      window: Math.floor(othrys.claude.context.used / 0.86),
    })
    const session = await titan.chat({ text: 'Fill before the owner joins' })
    await awaitPass({
      titan,
      session,
    })
    await titan.chat({ text: 'Answer this owner input in the running turn' })
    clock.set({ at: '2026-01-11T12:11:00Z' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Another separate task',
        '--brief',
        'Synthetic task',
      ],
    })
    await until({
      what: 'the expired pass to close without cutting the owner turn',
      check: () => passes({ titan })[0]?.state === 'failed',
    })
    expect(session.interrupts ?? 0).toBe(0)
    expect(compactions({ titan })).toHaveLength(0)
    held.release()
    await done({ titan })
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
  },
)
