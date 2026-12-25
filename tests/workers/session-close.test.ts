// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys
let stallPolls = 0

beforeAll(async () => {
  othrys = await startOthrys({
    idleDelay: 100,
    stallDelay: 1000,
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
