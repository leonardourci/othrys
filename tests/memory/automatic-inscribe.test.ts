// Runs for: apps/server/agents, apps/server/chat, apps/server/memory, apps/server/messages, apps/server/titan, apps/server/workers
// Holds: automatic Titan passes, owner priority, failure, timeout, native compaction and restart recovery.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { titanDir } from '#store/home-migration.ts'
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

const idle = async ({ titan }: { titan: Titan }) => await until({
  what: 'Titan to finish the turn',
  check: () => !othrys.home().scopes[titan.id]?.queue?.chat.working,
})

const done = async ({ titan }: { titan: Titan }) => await until({
  what: 'automatic inscribe and compaction to settle',
  check: () => {
    const path = join(
      titanDir({ titanId: titan.id }),
      'automatic-inscribe.json',
    )

    return existsSync(path) && JSON.parse(readFileSync(
      path,
      'utf8',
    )).filling?.phase === 'done'
  },
})

const compactNext = ({ titan }: { titan: Titan }) => othrys.claude.plan({
  titan: titan.id,
  text: '/compact',
  compacting: true,
  compactTo: 100,
})

const holdPass = ({ titan }: { titan: Titan }) => othrys.claude.plan({
  titan: titan.id,
  match: ({ text }) => text.includes(AUTOMATIC_ASK),
  hold: true,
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
      text: 'Fill only the worker',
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
    await titan.chat({ text: 'This owner input joins the running pass' })
    expect(session.received.some(text => text.includes('This owner input joins the running pass'))).toBe(true)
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
    expect(compactions({ titan }).filter(operation => operation.state === 'done')).toHaveLength(1)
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
    await finish({ titan })
    held.release()
    await done({ titan })
    await titan.chat({ text: 'Continue after native compaction' })
    await idle({ titan })
    expect(passes({ titan })).toHaveLength(1)
    expect(compactions({ titan })).toHaveLength(1)
    expect(stateOf({ titan }).titanMessages?.filter(message => message.text === 'Inscribed and compacted')).toHaveLength(1)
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
