// Runs for: apps/server/machines, apps/server/setup, apps/vitals/tests/recorded/answers, apps/web/src/machines
// Holds: `machines` and `machine` against a stand-in for `othrys-vitals` that replays the real program's answers: a machine that is away hides only itself, spans with gaps, a program too old for them, what ran joined from both sides under today's titles, turns told to the program and told again after it was away, and none from a home other than `~/.othrys`, the heat line in the chats at work with its hour and the red icon, a heat round that asks nothing without the program, adding by address, names, finding machines on Tailscale, installing, updating and removing the program Othrys brings along, with a pretend one in a scratch folder, which an Othrys on another home leaves alone, and installing it on another computer: the real scripts over a stand-in for `ssh` that runs them in a home of their own, the pasted line, another user name, a changed key and a damaged copy.
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { readEvents } from '#store/event-log.ts'
import { isHeatLine } from '#machines/heat-text.ts'
import type { Machine } from '#machines/model.ts'
import { updateProgram } from '#machines/machines.service.ts'
import { othrysHome } from '#store/paths.ts'
import { watchAgent } from '#agents/agent-memory.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { makeAnotherHomeTheDefault, makeThisTheDefaultHome } from '../setup/default-home.ts'
import { removeScratch } from '../setup/scratch.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { remoteComputer } from '../setup/remote-computer.ts'
import { fakeTailscale } from '../setup/tailscale.ts'
import { fakeVitals, fakeVitalsProgram } from '../setup/vitals.ts'
import { holdTurn, MINUTE_MS, minutesFrom, workedTask } from '../setup/worked-task.ts'

const NOBODY = 'http://127.0.0.1:9'

let othrys: Othrys

beforeAll(async () => {
  makeThisTheDefaultHome()
  othrys = await startOthrys({ heatCheckMs: 100 })
})

const setMachines = async ({
  here,
  others = [],
}: {
  here: string
  others?: string[]
}) => {
  editSettings({
    change: ({ document }) => {
      document.global.machines = {
        here,
        others,
      }
    },
  })
  await until({
    what: 'the machines in the page settings',
    check: () => {
      const machines = othrys.home().settings.settings.machines

      return machines.here === here && machines.others.length === others.length
        && machines.others.every((
          address,
          index,
        ) => address === others[index])
    },
  })
}

const useMachines = async ({
  here,
  others = [],
}: {
  here: string
  others?: string[]
}) => {
  const titan = await othrys.titan()
  await setMachines({
    here,
    others,
  })

  return titan
}

const logLines = ({ operation }: { operation: string }) => {
  const folder = join(
    othrysHome(),
    'logs',
  )

  return readdirSync(folder).flatMap(file => readFileSync(
    join(
      folder,
      file,
    ),
    'utf8',
  ).split('\n'))
    .filter(line => line.includes(`"${operation}"`))
    .map(line => JSON.parse(line) as {
      at: string
      status: string
      name: string
      count?: number
    })
}

const machineLines = async () => {
  await flushLogs()

  return logLines({ operation: 'machines.answer' })
}

test(
  'the page and the CLI read every machine, and one that does not answer hides only itself',
  async () => {
    const vitals = await fakeVitals()
    const titan = await useMachines({
      here: vitals.address,
      others: [
        NOBODY,
        'http://[',
      ],
    })
    const expected = [
      {
        address: vitals.address,
        reach: 'here',
        reading: {
          name: 'studio',
          system: 'macOS 26.6.2 Tahoe',
          cores: {
            total: 15,
            unit: 'cores',
          },
          heat: { state: 'warm' },
          memory: { totalBytes: 51539607552 },
          disk: { totalBytes: 994610155520 },
        },
      },
      {
        address: NOBODY,
        reach: 'address',
      },
      {
        address: 'http://[',
        reach: 'address',
      },
    ]
    const page = await titan.page()

    expect(await page.send({
      name: 'machines',
      args: [],
    })).toMatchObject({ machines: expected })

    const { machines } = await titan.owner({ args: ['machines'] })
    expect(machines).toMatchObject(expected)
    expect(machines[1]).toEqual({
      address: NOBODY,
      reach: 'address',
    })
  },
)

test(
  'a machine that stops answering is logged once, and once more when it is back',
  async () => {
    const vitals = await fakeVitals()
    const titan = await useMachines({ here: vitals.address })
    const read = () => titan.owner({ args: ['machines'] })
    const before = (await machineLines()).length

    await read()
    vitals.sleep()
    await read()
    await read()
    vitals.wake()
    await read()

    expect((await machineLines()).slice(before).map(line => `${line.name} ${line.status}`)).toEqual([
      'here away',
      'here back',
    ])
  },
)

interface RanRow {
  title: string
  opens?: object
  ms: number
  spans: object[]
}

const ranInTheHourBefore = ({
  address,
  time,
  points,
}: {
  address: string
  time: string
  points?: number
}) => ({
  args: [
    'machines',
    '--address',
    address,
    '--from',
    minutesFrom({
      time,
      minutes: -60,
    }),
    '--to',
    minutesFrom({
      time,
      minutes: 1,
    }),
    '--ran',
    ...(points === undefined ? [] : [
      '--points',
      String(points),
    ]),
  ],
})

const inMinutes = ({ ran }: { ran: RanRow[] }) => ran.map(({
  title,
  opens,
  ms,
  spans,
}) => ({
  title,
  opens,
  minutes: Math.round(ms / MINUTE_MS),
  bars: spans.length,
}))

test(
  'what ran here lists each thing once: tasks and Titans under today\'s name, anything else under its own',
  async () => {
    const vitals = await fakeVitals()
    const titan = await useMachines({ here: vitals.address })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Hera',
      ],
    })
    const {
      id: task,
      worked,
    } = await workedTask({
      titan,
      key: 'seen',
    })
    const run = ({
      name = 'Othrys task',
      ref,
      from,
      to,
    }: {
      name?: string
      ref?: string
      from: number
      to: number
    }) => ({
      name,
      ref,
      start: minutesFrom({
        time: worked,
        minutes: -from,
      }),
      end: minutesFrom({
        time: worked,
        minutes: -to,
      }),
    })
    vitals.keepRuns({
      runs: [
        run({
          ref: task,
          from: 40,
          to: 10,
        }),
        run({
          ref: task,
          from: 30,
          to: 20,
        }),
        run({
          name: 'Android build',
          from: 35,
          to: 25,
        }),
        run({
          name: 'Android build',
          from: 22,
          to: 12,
        }),
        run({
          ref: 'task-of-another-home',
          from: 75,
          to: 50,
        }),
        run({
          ref: `$titan/${titan.id}`,
          from: 9,
          to: 4,
        }),
      ],
    })

    const read = async ({ points }: { points?: number } = {}) => {
      const { ran } = await titan.owner(ranInTheHourBefore({
        address: vitals.address,
        time: worked,
        points,
      }))

      // The tasks of other tests on this server worked for a moment only.
      return inMinutes({ ran: ran as RanRow[] }).filter(row => row.minutes > 0)
    }

    expect(await read()).toEqual([
      {
        title: 'Task seen',
        opens: {
          titan: titan.id,
          task,
        },
        minutes: 30,
        bars: 2,
      },
      {
        title: 'Android build',
        minutes: 20,
        bars: 2,
      },
      {
        title: 'Othrys task',
        minutes: 10,
        bars: 1,
      },
      {
        title: 'Hera',
        opens: { titan: titan.id },
        minutes: 5,
        bars: 1,
      },
    ])

    await titan.owner({
      args: [
        'task',
        'rename',
        'seen',
        '--title',
        'Seen again',
      ],
    })
    const wide = await read({ points: 10 })
    expect(wide.slice(
      0,
      2,
    )).toMatchObject([
      { title: 'Seen again' },
      {
        title: 'Android build',
        minutes: 20,
        bars: 1,
      },
    ])
  },
)

test(
  'a question for few rows gets the longest ones and the count of all at each part, and asks the machine only for what is new',
  async () => {
    const laptop = await fakeVitals()
    const titan = await useMachines({
      here: NOBODY,
      others: [laptop.address],
    })
    const start = '2026-01-05T10:00:00.000Z'
    const run = ({
      name,
      from,
      to,
    }: {
      name: string
      from: number
      to: number
    }) => ({
      id: name,
      name,
      start: minutesFrom({
        time: start,
        minutes: from,
      }),
      end: minutesFrom({
        time: start,
        minutes: to,
      }),
    })
    laptop.keepRuns({
      runs: [
        run({
          name: 'short',
          from: 0,
          to: 10,
        }),
        run({
          name: 'long',
          from: 5,
          to: 40,
        }),
        run({
          name: 'middle',
          from: 20,
          to: 45,
        }),
      ],
    })
    const read = () => titan.owner({
      args: [
        'machines',
        '--address',
        laptop.address,
        '--from',
        start,
        '--to',
        minutesFrom({
          time: start,
          minutes: 60,
        }),
        '--points',
        '6',
        '--ran',
        '--rows',
        '2',
      ],
    })
    const {
      ran,
      total,
      running,
    } = await read()

    expect((ran as RanRow[]).map(row => row.title)).toEqual([
      'long',
      'middle',
    ])
    expect(total).toBe(3)
    expect(running.all).toEqual([
      2,
      1,
      2,
      2,
      0,
      0,
    ])

    laptop.asked.length = 0
    await read()
    const asked = laptop.asked.filter(url => url.startsWith('GET /v1/runs'))
    expect(asked.filter(url => url.includes('2026-01-05'))).toEqual([])
  },
)

test(
  'without othrys-vitals this machine still shows its own tasks, and another machine only what it kept itself',
  async () => {
    const laptop = await fakeVitals()
    const titan = await useMachines({
      here: NOBODY,
      others: [laptop.address],
    })
    const {
      id: task,
      worked,
    } = await workedTask({
      titan,
      key: 'alone',
    })
    const here = await titan.owner(ranInTheHourBefore({
      address: NOBODY,
      time: worked,
    }))
    expect(inMinutes({ ran: here.ran as RanRow[] })).toContainEqual({
      title: 'Task alone',
      opens: {
        titan: titan.id,
        task,
      },
      minutes: 0,
      bars: 1,
    })

    const onLaptop = ranInTheHourBefore({
      address: laptop.address,
      time: worked,
    })
    expect(await titan.ownerRefused(onLaptop)).toMatchObject({ code: 'VITALS_TOO_OLD' })

    laptop.keepRuns({
      runs: [
        {
          name: 'Othrys task',
          ref: task,
          start: minutesFrom({
            time: worked,
            minutes: -5,
          }),
        },
      ],
    })
    const there = await titan.owner(onLaptop)
    expect(inMinutes({ ran: there.ran as RanRow[] })).toEqual([
      {
        title: 'Task alone',
        opens: {
          titan: titan.id,
          task,
        },
        minutes: 6,
        bars: 1,
      },
    ])
  },
)

test(
  'othrys-vitals hears of a turn with its process when it starts, and of turns it missed when it is back',
  async () => {
    const vitals = await fakeVitals()
    vitals.keepRuns({ runs: [] })
    const titan = await useMachines({ here: vitals.address })
    const kept = ({ task }: { task: string }) => vitals.keptRuns().filter(run => run.ref === task)
    const told = await workedTask({
      titan,
      key: 'told',
    })
    const firstTurn = {
      id: `${told.id}@${told.worked}`,
      name: 'Othrys task',
      kind: 'turn',
      ref: told.id,
      start: told.worked,
      end: expect.any(String),
    }
    await until({
      what: 'the first turn in othrys-vitals',
      check: () => kept({ task: told.id })[0]?.end,
    })
    expect(kept({ task: told.id })).toEqual([firstTurn])

    const agent = Object.assign(
      new EventEmitter(),
      { pid: 4242 },
    )
    watchAgent({
      child: agent as unknown as ChildProcess,
      ids: {
        titanId: titan.id,
        taskId: told.id,
      },
    })
    onTestFinished(() => void agent.emit('exit'))
    const turn = othrys.claude.plan({
      titan: titan.id,
      reply: 'Checked.',
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'told',
        '--text',
        'check it again',
        '--harness',
        'claude',
      ],
    })
    const running = await until({
      what: 'the running turn in othrys-vitals',
      check: () => kept({ task: told.id })[1],
    })
    expect(running).toMatchObject({ pid: 4242 })
    expect(running.end).toBeUndefined()

    vitals.sleep()
    turn.release()
    const missed = await workedTask({
      titan,
      key: 'missed',
    })
    await titan.owner({ args: ['machines'] })
    vitals.wake()
    await titan.owner({ args: ['machines'] })
    await until({
      what: 'the turns that ended while othrys-vitals was away',
      check: () => kept({ task: told.id })[1]?.end && kept({ task: missed.id })[0]?.end,
    })
    expect(kept({ task: told.id })).toHaveLength(2)
    expect(kept({ task: missed.id })).toHaveLength(1)
    expect(JSON.stringify(vitals.keptRuns())).not.toContain('Task ')

    vitals.keepRuns({ runs: [] })
    await othrys.restart()
    await until({
      what: 'the turns of before the restart',
      check: () => kept({ task: told.id }).length === 2 && kept({ task: missed.id })[0]?.end,
    })
    expect(kept({ task: told.id })[0]).toEqual(firstTurn)
  },
)

test(
  'an Othrys on another home than ~/.othrys reads othrys-vitals and tells it nothing, not even after a restart',
  async () => {
    const vitals = await fakeVitals()
    vitals.keepRuns({ runs: [] })
    const titan = await useMachines({ here: vitals.address })
    makeAnotherHomeTheDefault()

    const { id } = await workedTask({
      titan,
      key: 'on-a-trial-home',
    })
    const toldRuns = () => vitals.keptRuns().filter(run => run.ref === id)
    await othrys.restart()
    const { machines } = await titan.owner({ args: ['machines'] })
    expect(machines[0].reading).toMatchObject({ name: 'studio' })
    expect(toldRuns()).toEqual([])

    makeThisTheDefaultHome()
    await until({
      what: 'the same turn told from the default home',
      check: async () => {
        await titan.owner({ args: ['machines'] })

        return toldRuns().some(run => run.end)
      },
    })
  },
)

test(
  'a turn is told to othrys-vitals without asking it anything or reading the times of any task',
  async () => {
    const vitals = await fakeVitals()
    vitals.keepRuns({ runs: [] })
    const titan = await useMachines({ here: vitals.address })

    const toldTurn = async ({ key }: { key: string }) => {
      const task = await workedTask({
        titan,
        key,
      })
      await until({
        what: `the turn of ${key} in othrys-vitals`,
        check: () => vitals.keptRuns().some(run => run.ref === task.id && run.end),
      })

      return task
    }

    await toldTurn({ key: 'after-what-earlier-tests-missed' })
    vitals.asked.length = 0
    const { worked } = await toldTurn({ key: 'only-this-one' })
    await flushLogs()

    expect(vitals.asked.filter(url => url.startsWith('GET /v1/runs'))).toEqual([])
    expect(logLines({ operation: 'times.read' }).filter(line => line.count !== undefined && line.at > worked)).toEqual([])
  },
)

test(
  'a missed turn is told as soon as othrys-vitals is back, also before the old days are filled in',
  async () => {
    const vitals = await fakeVitals()
    vitals.keepRuns({ runs: [] })
    await useMachines({ here: vitals.address })
    await othrys.restart({
      calmAfterStartMs: 60 * MINUTE_MS,
      whileStopped: () => removeScratch({
        path: join(
          othrysHome(),
          'ran',
        ),
      }),
    })
    const titan = await othrys.titan()
    vitals.sleep()
    vitals.asked.length = 0
    await titan.owner({ args: ['machines'] })
    const { id } = await workedTask({
      titan,
      key: 'missed-early',
    })
    await until({
      what: 'the call that nobody answers',
      check: () => vitals.asked.includes('POST /v1/runs'),
    })
    vitals.wake()
    await until({
      what: 'the missed turn in othrys-vitals',
      check: async () => {
        await titan.owner({ args: ['machines'] })

        return vitals.keptRuns().some(run => run.ref === id && run.end)
      },
    })
    await othrys.restart()
  },
)

test(
  'a turn that cannot be written to the file of its day is told all the same, and the next start finds it',
  async () => {
    const vitals = await fakeVitals()
    vitals.keepRuns({ runs: [] })
    const titan = await useMachines({ here: vitals.address })

    const turnOf = async ({ key }: { key: string }) => {
      const task = await workedTask({
        titan,
        key,
      })
      await until({
        what: `the turn of ${key} in othrys-vitals`,
        check: () => vitals.keptRuns().some(run => run.ref === task.id && run.end),
      })

      return task
    }

    const { worked } = await turnOf({ key: 'before-the-full-disk' })
    const today = join(
      othrysHome(),
      'ran',
      `${worked.slice(
        0,
        10,
      )}.jsonl`,
    )
    rmSync(today)
    mkdirSync(today)
    await turnOf({ key: 'on-the-full-disk' })
    rmSync(
      today,
      { recursive: true },
    )
    const { worked: last } = await turnOf({ key: 'after-the-full-disk' })

    await othrys.restart()
    vitals.keepRuns({ runs: [] })
    const { ran } = await titan.owner(ranInTheHourBefore({
      address: vitals.address,
      time: last,
    }))
    expect((ran as RanRow[]).map(row => row.title)).toEqual(expect.arrayContaining([
      'Task before-the-full-disk',
      'Task on-the-full-disk',
      'Task after-the-full-disk',
    ]))
  },
)

const hotIcon = ({ address }: { address: string }) => othrys.home().hotMachines.includes(address)

const heatLines = ({ titan }: { titan: Titan }) => readEvents({
  titanId: titan.id,
  types: ['titan.message'],
}).flatMap(({
  type,
  data,
}) => type === 'titan.message' && isHeatLine(data) ? [
  {
    text: data.text,
    task: data.task,
  },
] : [])

test(
  'slowing down writes one line in each chat at work, at most one an hour, and the icon follows the last reading',
  async () => {
    const vitals = await fakeVitals()
    const titan = await useMachines({ here: vitals.address })
    const idle = await othrys.titan()
    const {
      id,
      worked,
      worker,
    } = await workedTask({
      titan,
      key: 'warm',
    })
    const turn = await holdTurn({
      app: othrys,
      titan,
      key: 'warm',
    })

    const slowDown = async ({ minutes }: { minutes: number }) => {
      vitals.setHeat({
        state: 'hot',
        celsius: 91.4,
        hotSince: minutesFrom({
          time: worked,
          minutes,
        }),
      })
      await until({
        what: 'the icon to turn red',
        check: () => hotIcon(vitals),
      })
    }

    const coolDown = async () => {
      vitals.setHeat({
        state: 'warm',
        celsius: 80,
      })
      await until({
        what: 'the icon to go back to normal',
        check: () => !hotIcon(vitals),
      })
    }

    const text = 'studio is slowing down because of heat · 91 °C'
    const linesOfOneStart = [
      {
        text,
        task: undefined,
      },
      {
        text,
        task: id,
      },
    ]

    await slowDown({ minutes: 0 })
    await until({
      what: 'the first lines',
      check: () => heatLines({ titan }).length === 2,
    })
    expect(heatLines({ titan })).toEqual(linesOfOneStart)

    await coolDown()
    await slowDown({ minutes: 30 })
    await coolDown()
    await slowDown({ minutes: 70 })
    await until({
      what: 'the lines of a start after the hour',
      check: () => heatLines({ titan }).length > 2,
    })
    expect(heatLines({ titan })).toEqual([
      ...linesOfOneStart,
      ...linesOfOneStart,
    ])
    expect(heatLines({ titan: idle })).toEqual([])

    vitals.sleep()
    await until({
      what: 'the icon to forget a machine that is away',
      check: () => !hotIcon(vitals),
    })

    turn.release()
    await titan.owner({
      args: [
        'task',
        'send',
        'warm',
        '--text',
        'go on',
        '--harness',
        'claude',
      ],
    })
    const told = await until({
      what: 'the worker to get the next message',
      check: () => worker.received.find(message => message.includes('go on')),
    })
    expect(told.split(`Othrys: ${text}.`)).toHaveLength(2)
  },
)

test(
  'the heat round leaves a program alone that is not installed, and asks a machine that is away only now and then',
  async () => {
    const program = fakeVitalsProgram()
    const startedByHand = await fakeVitals()
    const awake = await fakeVitals()
    const away = await fakeVitals()
    away.sleep()
    const realFetch = fetch

    // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
    const reroutedFetch: typeof fetch = (
      input,
      init,
    ) => realFetch(
      String(input).replace(
        'http://127.0.0.1:4748',
        startedByHand.address,
      ),
      init,
    )

    vi.stubGlobal(
      'fetch',
      reroutedFetch,
    )
    onTestFinished(() => void vi.unstubAllGlobals())
    const titan = await useMachines({
      here: '',
      others: [
        awake.address,
        away.address,
      ],
    })

    const roundsPassed = ({ rounds }: { rounds: number }) => {
      const before = awake.asked.length

      return until({
        what: `${rounds} more rounds`,
        check: () => awake.asked.length >= before + rounds,
      })
    }

    const waitForRoundsBegunBeforeThePause = () => roundsPassed({ rounds: 2 })

    await titan.owner({ args: ['machines'] })
    await waitForRoundsBegunBeforeThePause()
    const heard = {
      startedByHand: startedByHand.asked.length,
      away: away.asked.length,
    }
    await roundsPassed({ rounds: 4 })

    expect(program.installed()).toBeUndefined()
    expect(startedByHand.asked).toHaveLength(heard.startedByHand)
    expect(away.asked).toHaveLength(heard.away)
  },
)

const span = ({ address }: { address: string }) => ({
  args: [
    'machines',
    '--address',
    address,
    '--from',
    '2026-12-24T19:00:00Z',
    '--to',
    '2026-12-24T21:00:00Z',
    '--points',
    '24',
  ],
})

test(
  'a span of a machine arrives as othrys-vitals counted it, with partly watched points and the slowdown',
  async () => {
    const vitals = await fakeVitals()
    const titan = await useMachines({ here: vitals.address })
    const { history } = await titan.owner(span(vitals))

    expect(vitals.asked.filter(url => url.startsWith('GET /v1/history'))).toEqual(['GET /v1/history?from=2026-12-24T19%3A00%3A00Z&to=2026-12-24T21%3A00%3A00Z&points=24'])
    expect(history.points).toHaveLength(24)
    expect(history).toMatchObject({
      hottest: {
        at: '2026-12-24T19:09:00Z',
        celsius: 101,
      },
      hot: {
        times: 1,
        minutes: 14,
        first: '2026-12-24T19:08:00Z',
      },
      since: '2026-12-24T19:03:00Z',
    })
    expect(history.points.slice(
      0,
      2,
    )).toEqual([
      {
        at: '2026-12-24T19:00:00Z',
        minutes: 2,
        cores: {
          total: 15,
          inUse: 5.9,
          most: 6.5,
        },
        heat: {
          celsius: 85.6,
          mostCelsius: 87.4,
          hotMinutes: 0,
        },
        memory: {
          totalBytes: 51_539_607_552,
          usedBytes: 35_060_170_752,
        },
      },
      {
        at: '2026-12-24T19:05:00Z',
        minutes: 5,
        cores: {
          total: 15,
          inUse: 7.5,
          most: 10.2,
        },
        heat: {
          celsius: 92.9,
          mostCelsius: 101,
          hotMinutes: 2,
        },
        memory: {
          totalBytes: 51_539_607_552,
          usedBytes: 34_201_269_043,
        },
      },
    ])
  },
)

test(
  'the machines answer together with their charts and never wait for one that is slow',
  async () => {
    const quick = await fakeVitals({ history: 'filled' })
    const slow = await fakeVitals({ history: 'filled' })
    const titan = await useMachines({
      here: quick.address,
      others: [slow.address],
    })

    const read = async () => {
      const { machines } = await titan.owner({
        args: [
          'machines',
          '--last',
          '1h',
          '--points',
          '75',
        ],
      })

      return (machines as Machine[]).map(({
        asking,
        reading,
        history,
      }) => ({
        asking,
        answers: reading !== undefined,
        charts: history !== undefined,
      }))
    }

    const complete = {
      asking: undefined,
      answers: true,
      charts: true,
    }
    const release = slow.holdHistory()
    await until({
      what: 'the quick machine with its chart',
      check: async () => (await read())[0]!.charts,
    })
    expect(await read()).toEqual([
      complete,
      {
        asking: true,
        answers: true,
        charts: false,
      },
    ])

    const asked = () => slow.asked.filter(url => url.startsWith('GET /v1/history')).length
    const askedWhileSlow = asked()
    await read()
    await read()
    expect(asked()).toBe(askedWhileSlow)

    release()
    await until({
      what: 'the slow machine with its chart',
      check: async () => (await read())[1]!.charts,
    })
    slow.holdHistory()
    expect(await read()).toEqual([
      complete,
      complete,
    ])
  },
)

test(
  'a computer that does not say how hot it is keeps its other readings',
  async () => {
    const vitals = await fakeVitals({ saysHeat: false })
    const titan = await useMachines({ here: vitals.address })
    const { history } = await titan.owner(span(vitals))

    expect(history.hottest).toBeNull()
    expect(history.points[0]).toMatchObject({
      cores: { inUse: 5.9 },
      heat: {
        celsius: null,
        mostCelsius: null,
        hotMinutes: null,
      },
    })
  },
)

test(
  'an othrys-vitals from before paged history says that it is too old',
  async () => {
    const vitals = await fakeVitals({ history: 'minutes' })
    const titan = await useMachines({ here: vitals.address })

    expect(await titan.ownerRefused({
      args: [
        'machines',
        '--address',
        vitals.address,
        '--from',
        '2026-12-24T15:00:00Z',
      ],
    })).toMatchObject({ code: 'VITALS_TOO_OLD' })
  },
)

test(
  'a machine is added once by its address, and only while othrys-vitals answers there',
  async () => {
    const here = await fakeVitals()
    const laptop = await fakeVitals()
    const titan = await useMachines({ here: here.address })
    const add = [
      'machine',
      '--add',
      '--address',
    ]

    expect(await titan.ownerRefused({
      args: [
        ...add,
        NOBODY,
      ],
    })).toMatchObject({ code: 'MACHINE_UNREACHABLE' })
    expect(await titan.ownerRefused({
      args: [
        ...add,
        'not an address',
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })

    const typed = laptop.address.replace(
      'http://',
      '',
    )
    expect(await titan.owner({
      args: [
        ...add,
        typed,
      ],
    })).toMatchObject({
      changed: true,
      machine: {
        address: laptop.address,
        reach: 'address',
      },
    })
    expect(await titan.owner({
      args: [
        ...add,
        `${laptop.address}/v1/now`,
      ],
    })).toMatchObject({ changed: false })
    expect(savedSettings().global.machines).toEqual({
      here: here.address,
      others: [laptop.address],
    })
  },
)

test(
  'a new name is kept by the machine itself, and its refusal keeps its own words',
  async () => {
    const vitals = await fakeVitals()
    const titan = await useMachines({ here: vitals.address })
    const rename = ({ name }: { name: string }) => [
      'machine',
      '--address',
      vitals.address,
      '--name',
      name,
    ]
    const shownName = async () => (await titan.owner({ args: ['machines'] })).machines[0].reading.name

    await titan.owner({ args: rename({ name: ' Mac ' }) })
    expect(await shownName()).toBe('Mac')

    expect(await titan.ownerRefused({ args: rename({ name: 'x'.repeat(61) }) })).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('60 characters'),
    })

    await titan.owner({ args: rename({ name: '' }) })
    expect(await shownName()).toBe('studio')
  },
)

test(
  'finding machines lists the owner’s own computers on Tailscale and whether othrys-vitals answers there',
  async () => {
    const vitals = await fakeVitals()
    const homelab = 'https://homelab.tail1234.ts.net:4748'
    const peer = ({
      name,
      os = 'linux',
      online = true,
      user = 1,
    }: {
      name: string
      os?: string
      online?: boolean
      user?: number
    }) => ({
      DNSName: `${name}.tail1234.ts.net.`,
      OS: os,
      Online: online,
      UserID: user,
    })
    fakeTailscale({
      status: {
        BackendState: 'Running',
        Self: {
          DNSName: 'studio.tail1234.ts.net.',
          UserID: 1,
        },
        Peer: {
          a: peer({ name: 'homelab' }),
          b: peer({
            name: 'old-mac',
            os: 'macOS',
            online: false,
          }),
          c: peer({
            name: 'phone',
            os: 'iOS',
          }),
          d: peer({
            name: 'colleague',
            user: 2,
          }),
          e: peer({ name: 'bare' }),
        },
      },
      serve: {},
    })
    const realFetch = fetch

    // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
    const reroutedFetch: typeof fetch = (
      input,
      init,
    ) => {
      const url = String(input)
      const remote = new URL(url)

      if (remote.hostname === 'homelab.tail1234.ts.net' && remote.protocol === 'http:') {
        return realFetch(
          url.replace(
            remote.origin,
            vitals.address,
          ),
          init,
        )
      }

      if (remote.hostname.endsWith('.tail1234.ts.net')) {
        return Promise.reject(new TypeError('synthetic machine is unavailable'))
      }

      return realFetch(
        input,
        init,
      )
    }

    vi.stubGlobal(
      'fetch',
      reroutedFetch,
    )
    onTestFinished(async () => {
      await setMachines({ here: NOBODY })
      vi.unstubAllGlobals()
    })
    const titan = await useMachines({
      here: vitals.address,
      others: ['https://old-mac.tail1234.ts.net:4748'],
    })

    const {
      tailscale,
      found,
    } = await titan.owner({
      args: [
        'machines',
        '--find',
      ],
    })

    expect(tailscale).toBe('running')
    expect(found.map((machine: {
      name: string
      online: boolean
      added: boolean
      reading?: unknown
    }) => ({
      name: machine.name,
      online: machine.online,
      added: machine.added,
      answers: machine.reading !== undefined,
    }))).toEqual([
      {
        name: 'homelab',
        online: true,
        added: false,
        answers: true,
      },
      {
        name: 'old-mac',
        online: false,
        added: true,
        answers: false,
      },
      {
        name: 'bare',
        online: true,
        added: false,
        answers: false,
      },
    ])
    expect(found[0]).toMatchObject({
      address: homelab,
      system: 'Linux',
    })
  },
)

const machine = ({ step }: { step: 'install' | 'uninstall' }) => ({
  args: [
    'machine',
    `--${step}`,
  ],
})

test(
  'othrys-vitals is installed only when asked, and a start brings its newer copy only when it differs',
  async () => {
    const program = fakeVitalsProgram()
    const titan = await useMachines({ here: '' })
    await updateProgram()
    expect(program.calls()).toEqual([])

    await titan.owner(machine({ step: 'install' }))
    expect(program.installed()).toBe(program.own())
    await updateProgram()
    expect(program.calls()).toEqual(['install'])

    program.bring({ version: '0.10.0' })
    await othrys.restart()
    await until({
      what: 'the copy this Othrys brings',
      check: () => program.installed() === program.own(),
    })
    expect(program.calls()).toEqual([
      'install',
      'install',
    ])

    program.bring({ version: '0.9.0' })
    await updateProgram()
    expect(program.installed()).toContain('0.10.0')

    await (await othrys.titan()).owner(machine({ step: 'uninstall' }))
    expect(program.installed()).toBeUndefined()
    await updateProgram()
    expect(program.calls()).toEqual([
      'install',
      'install',
      'uninstall',
    ])
  },
)

test(
  'installing and removing at the same time run one after the other',
  async () => {
    const program = fakeVitalsProgram()
    const titan = await useMachines({ here: '' })
    const run = ({ step }: { step: 'install' | 'uninstall' }) => titan.owner(machine({ step }))
    await run({ step: 'install' })
    await Promise.all([
      run({ step: 'install' }),
      run({ step: 'uninstall' }),
      run({ step: 'install' }),
    ])

    expect(program.calls().toSorted()).toEqual([
      'install',
      'install',
      'install',
      'uninstall',
    ])
    expect(program.overlaps()).toBeUndefined()
  },
)

test(
  'a failed install keeps the program’s own words, and a build without one for this computer says so',
  async () => {
    const program = fakeVitalsProgram()
    const titan = await useMachines({ here: '' })
    const shown = async () => (await titan.owner({ args: ['machines'] })).machines[0].program
    program.refuse({ why: 'Port 4748 already has an answer.' })

    expect(await titan.ownerRefused(machine({ step: 'install' }))).toMatchObject({
      code: 'VITALS_FAILED',
      error: expect.stringContaining('Port 4748'),
    })
    expect(await shown()).toEqual({
      installed: false,
      offered: true,
    })

    vi.stubEnv(
      'OTHRYS_VITALS_PROGRAM',
      '/no/such/program',
    )
    expect(await titan.ownerRefused(machine({ step: 'install' }))).toMatchObject({ code: 'NOT_FOUND' })
    expect(await shown()).toEqual({
      installed: false,
      offered: false,
    })
  },
)

test(
  'an Othrys on another home than ~/.othrys never updates, installs or removes othrys-vitals',
  async () => {
    const program = fakeVitalsProgram()
    const titan = await useMachines({ here: '' })
    await titan.owner(machine({ step: 'install' }))
    const installed = program.installed()
    program.bring({ version: '0.10.0' })
    makeAnotherHomeTheDefault()

    await updateProgram()

    for (const step of [
      'install',
      'uninstall',
    ] as const) {
      expect(await titan.ownerRefused(machine({ step }))).toMatchObject({
        code: 'VALIDATION_ERROR',
        error: expect.stringContaining('~/.othrys'),
      })
    }

    expect(program.installed()).toBe(installed)
    expect(program.calls()).toEqual(['install'])

    makeThisTheDefaultHome()
    await updateProgram()
    expect(program.installed()).toBe(program.own())
  },
)

test(
  'with an address of the owner’s own, Othrys leaves the program on this machine alone',
  async () => {
    const program = fakeVitalsProgram()
    const vitals = await fakeVitals()
    const titan = await useMachines({ here: '' })
    await titan.owner(machine({ step: 'install' }))
    await useMachines({ here: vitals.address })
    program.bring({ version: '0.10.0' })
    await updateProgram()

    expect(program.calls()).toEqual(['install'])
    expect(await titan.ownerRefused(machine({ step: 'install' }))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await titan.ownerRefused(machine({ step: 'uninstall' }))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(program.installed()).toBeDefined()
    expect(program.calls()).toEqual(['install'])
    expect((await titan.owner({ args: ['machines'] })).machines[0].program).toBeUndefined()
  },
)

const installOn = ({
  address,
  user,
}: {
  address: string
  user?: string
}) => ({
  args: [
    'machine',
    '--install',
    '--address',
    address,
    ...(user === undefined ? [] : [
      '--user',
      user,
    ]),
  ],
})

const addedMachines = () => savedSettings().global.machines.others

test(
  'one command installs othrys-vitals over ssh on another computer of the owner, shares it and adds it',
  async () => {
    const titan = await useMachines({ here: NOBODY })
    const homelab = await remoteComputer({ port: othrys.port() })

    const answer = await titan.owner(installOn({ address: homelab.address }))
    expect(answer).toMatchObject({ installed: true })
    expect(homelab.program.calls()).toEqual(['install --share'])
    expect(homelab.lingers()).toEqual(process.platform === 'linux' ? ['enable-linger'] : [])
    expect(homelab.leftCopy()).toBe(false)
    expect(homelab.sshCalls().length).toBeGreaterThan(0)
    expect(homelab.sshCalls().filter(call => !call.includes('BatchMode=yes'))).toEqual([])
    expect(addedMachines()).toEqual([homelab.address])

    const { machines } = await titan.owner({ args: ['machines'] })
    expect(machines[1]).toMatchObject({
      address: homelab.address,
      reach: 'tailscale',
      reading: { name: 'studio' },
    })
    expect((await titan.owner({
      args: [
        'machines',
        '--find',
      ],
    })).found[0].install).toBeUndefined()
  },
)

test(
  'a computer that lets nobody in over ssh gets a line to paste, and is added once that line ran there',
  async () => {
    const titan = await useMachines({ here: NOBODY })
    const homelab = await remoteComputer({ port: othrys.port() })
    homelab.refuseSsh({ why: 'ssh: connect to host homelab port 22: Connection refused' })

    const {
      installed,
      asksUser,
      line,
    } = await titan.owner(installOn({ address: homelab.address }))
    expect({
      installed,
      asksUser,
      line,
    }).toEqual({
      installed: false,
      asksUser: false,
      line: 'curl -fsS https://studio.tail1234.ts.net/vitals | sh',
    })
    expect(addedMachines()).toEqual([])

    await homelab.paste({ line })
    expect(homelab.program.calls()).toEqual(['install --share'])
    expect(homelab.leftCopy()).toBe(false)
    await until({
      what: 'the machine to be added without anybody looking',
      check: () => addedMachines().includes(homelab.address),
    })
  },
)

test(
  'another user name is asked only when ssh refuses this one, and goes to ssh as it is',
  async () => {
    const titan = await useMachines({ here: NOBODY })
    const homelab = await remoteComputer({ port: othrys.port() })
    homelab.letInOnly({ user: 'nina' })

    expect(await titan.owner(installOn({ address: homelab.address }))).toMatchObject({
      installed: false,
      asksUser: true,
      line: expect.stringContaining('/vitals'),
    })
    expect(homelab.program.calls()).toEqual([])

    expect(await titan.owner(installOn({
      address: homelab.address,
      user: 'nina',
    }))).toMatchObject({ installed: true })
    expect(addedMachines()).toEqual([homelab.address])
  },
)

test(
  'a changed ssh key and a damaged copy stop the install before anything starts there',
  async () => {
    const titan = await useMachines({ here: NOBODY })
    const homelab = await remoteComputer({ port: othrys.port() })
    homelab.damageCopies()
    expect(await titan.ownerRefused(installOn({ address: homelab.address }))).toMatchObject({
      code: 'VITALS_FAILED',
      error: expect.stringContaining('checksum'),
    })
    expect(homelab.leftCopy()).toBe(false)

    homelab.refuseSsh({ why: '@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.' })
    expect(await titan.ownerRefused(installOn({ address: homelab.address }))).toMatchObject({ code: 'HOST_KEY_CHANGED' })
    expect(homelab.program.calls()).toEqual([])
    expect(addedMachines()).toEqual([])
  },
)

test(
  'ssh is only used for the owner’s own computers, and a user name cannot carry an ssh option',
  async () => {
    const titan = await useMachines({ here: NOBODY })
    const homelab = await remoteComputer({ port: othrys.port() })

    expect(await titan.ownerRefused(installOn({ address: 'https://elsewhere.example:4748' }))).toMatchObject({ code: 'NOT_FOUND' })
    expect(await titan.ownerRefused({
      args: [
        ...installOn({ address: homelab.address }).args,
        '--user=-oProxyCommand=true',
      ],
    })).toMatchObject({ error: expect.stringContaining('--user') })
    expect(homelab.sshCalls()).toEqual([])
  },
)

test(
  'the address of the pasted line answers PowerShell in its own language, and says when it has no program for a system',
  async () => {
    await useMachines({ here: NOBODY })
    const ask = ({
      path,
      agent,
    }: {
      path: string
      agent: string
    }) => fetch(
      `http://127.0.0.1:${othrys.port()}${path}`,
      { headers: { 'user-agent': agent } },
    )
    const forWindows = await (await ask({
      path: '/vitals',
      agent: 'Mozilla/5.0 (Windows NT 10.0; en-US) WindowsPowerShell/5.1.26100.1',
    })).text()
    expect(forWindows).toContain('Invoke-WebRequest')
    expect(await (await ask({
      path: '/vitals',
      agent: 'curl/8.7.1',
    })).text()).not.toContain('Invoke-WebRequest')
    expect((await ask({
      path: '/vitals/linux-riscv64',
      agent: 'curl/8.7.1',
    })).status).toBe(404)
  },
)

test(
  'a Windows computer gets the line for PowerShell at once, without trying ssh',
  async () => {
    const titan = await useMachines({ here: NOBODY })
    const laptop = await remoteComputer({
      port: othrys.port(),
      name: 'laptop',
      os: 'windows',
    })

    expect(await titan.owner(installOn({ address: laptop.address }))).toMatchObject({
      installed: false,
      line: 'irm https://studio.tail1234.ts.net/vitals | iex',
    })
    expect(laptop.sshCalls()).toEqual([])
  },
)
