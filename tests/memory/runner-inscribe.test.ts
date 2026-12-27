// Runs for: apps/server/agents, apps/server/chat, apps/server/memory, apps/server/messages, apps/server/runner, apps/server/titan, apps/server/workers
// Holds: native runner turns that finish or compact while Othrys is stopped, and an automatic pass that survives restart.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { titanDir } from '#store/home-migration.ts'
import { heardWith, inHome, letGo, startWithRunnerAgents } from '../setup/runner-agents.ts'
import { until, type Othrys, type Titan } from '../setup/othrys.ts'

const AUTOMATIC_ASK = 'Othrys is saving this Titan before automatic compaction'
let othrys: Othrys
beforeAll(async () => {
  othrys = await startWithRunnerAgents()
})
const stateOf = ({ titan }: { titan: Titan }) => loadTitan({ titanId: titan.id }).state
const passes = ({ titan }: { titan: Titan }) => stateOf({ titan }).historyMilestones?.filter(pass =>
  pass.kind === 'inscribe' && pass.id.startsWith('inscribe:auto:')) ?? []
const operations = ({ titan }: { titan: Titan }) =>
  stateOf({ titan }).cards.$titan?.compaction?.operations ?? []
const say = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'send',
    '--queue',
    '--text',
    text,
  ],
})
const holdPass = ({ release }: { release: string }) => writeFileSync(
  inHome({ name: 'held-input.json' }),
  JSON.stringify({
    match: AUTOMATIC_ASK,
    release,
    reply: 'NO_REPLY',
  }),
)

const finished = ({ text }: { text: string }) => {
  const path = inHome({ name: 'finished-native.jsonl' })

  return existsSync(path) && readFileSync(
    path,
    'utf8',
  ).split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as {
      text: string
      used: number
    })
    .find(row => row.text.includes(text))
}

const finishPass = async ({ titan }: { titan: Titan }) => {
  const pass = passes({ titan }).at(-1)!
  await titan.owner({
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

const settled = async ({ titan }: { titan: Titan }) => {
  try {
    await until({
      what: 'the saved pass and native compaction to settle',
      check: () => passes({ titan }).some(pass => pass.state === 'finished')
        && operations({ titan }).some(operation => operation.state === 'done')
        && stateOf({ titan }).cards.$titan?.sessionActivity === 'finished',
    })
  } catch (error) {
    throw new Error(
      JSON.stringify({
        passes: passes({ titan }),
        operations: operations({ titan }),
        activity: stateOf({ titan }).cards.$titan?.sessionActivity,
        queue: othrys.home().scopes[titan.id]?.queue,
      }),
      { cause: error },
    )
  }
}

test(
  'a runner-completed full turn starts its pass after takeover, and that pass survives another restart without a second ask',
  async () => {
    const titan = await othrys.titan()
    holdPass({ release: 'release-surviving-save' })
    await say({
      titan,
      text: 'A short native turn',
    })
    await until({
      what: 'the initial short native turn to end',
      check: () => finished({ text: 'A short native turn' }),
    })
    const text = 'Fill while Othrys is away [hold:finish-offline] [context:900/1000]'
    await say({
      titan,
      text,
    })
    const native = await until({
      what: 'the native turn to start',
      check: () => heardWith({ text })[0],
    })
    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        letGo({ hold: 'finish-offline' })
        const reading = await until({
          what: 'the full native turn to end while Othrys is away',
          check: () => finished({ text }),
        })
        expect(reading.used).toBe(900)
      },
    })
    await until({
      what: 'automatic inscribe to reach the surviving native session',
      check: () => {
        const inputs = heardWith({ text: AUTOMATIC_ASK })
        const asked = inputs.some(input => input.thread === native.thread)

        return asked && passes({ titan }).length === 1
      },
    })
    const id = passes({ titan })[0].id
    await othrys.restart({ restored: titan })
    expect(passes({ titan }).map(pass => pass.id)).toEqual([id])
    const inputs = heardWith({ text: AUTOMATIC_ASK })
    const requests = inputs.filter(input => input.thread === native.thread)
    expect(requests).toHaveLength(1)
    await finishPass({ titan })
    letGo({ hold: 'release-surviving-save' })
    await settled({ titan })
    expect(operations({ titan })).toHaveLength(1)
    expect(stateOf({ titan }).cards.$titan?.agent?.sessionId).toBe(native.thread)
    await othrys.restart({ restored: titan })
    await say({
      titan,
      text: 'No extra pass after recovery',
    })
    await until({
      what: 'the next native turn to finish',
      check: () => finished({ text: 'No extra pass after recovery' }),
    })
    expect(passes({ titan }).map(pass => pass.id)).toEqual([id])
  },
)

test(
  'an auto-compaction from before the first checkpoint gets one pass after takeover and no second compact',
  async () => {
    const titan = await othrys.titan()
    holdPass({ release: 'release-first-save' })
    const text = 'The first native turn [compact:first-offline]'
    await say({
      titan,
      text,
    })
    const native = await until({
      what: 'the first native turn to reach the runner',
      check: () => heardWith({ text })[0],
    })
    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        rmSync(
          join(
            titanDir({ titanId: titan.id }),
            'automatic-inscribe.json',
          ),
          { force: true },
        )
        letGo({ hold: 'first-offline' })
        await until({
          what: 'the first native turn to compact and finish while Othrys is away',
          check: () => finished({ text }),
        })
      },
    })
    await until({
      what: 'the missing-checkpoint compaction to get its inscribe pass',
      check: () => {
        const inputs = heardWith({ text: AUTOMATIC_ASK })
        const asked = inputs.some(input => input.thread === native.thread)

        return asked && passes({ titan }).length === 1
      },
    })
    expect(operations({ titan })).toHaveLength(1)
    await finishPass({ titan })
    letGo({ hold: 'release-first-save' })
    await settled({ titan })
    await say({
      titan,
      text: 'Continue after the recovered native compaction',
    })
    await until({
      what: 'the following native turn to end',
      check: () => finished({ text: 'Continue after the recovered native compaction' }),
    })
    expect(operations({ titan })).toHaveLength(1)
    expect(passes({ titan })).toHaveLength(1)
  },
)
