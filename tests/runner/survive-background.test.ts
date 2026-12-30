// Runs for: apps/server/runner, apps/server/workers, apps/server/routine-helper
// Holds: what goes on beside a turn in the runner when Othrys restarts or the runner dies: a worker's background command and a batch of the routine helper.
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { until, type Othrys, type Titan } from '../setup/othrys.ts'
import { alive, forgetHeard, gone, heard, heardWith, inHome, letGo, startWithRunnerAgents, startWorker, stopRunner } from '../setup/runner-agents.ts'
import { editSettings } from '../setup/settings-file.ts'
import { workerLine } from '../setup/worker-log.ts'

const IDLE_MS = 300

let othrys: Othrys

beforeAll(async () => {
  othrys = await startWithRunnerAgents({
    idleDelay: IDLE_MS,
    stallCheckDelay: 50,
    keepHelperOff: false,
  })
  editSettings({
    change: ({ document }) => {
      document.dispatch.helper = {
        effort: 'low',
        models: [
          {
            harness: 'codex',
            model: 'gpt-6-luna',
            account: 'codex:test',
          },
        ],
      }
    },
  })
})

afterEach(forgetHeard)

test.each([
  { version: 'before' },
  { version: 'after' },
])(
  'a worker keeps its background command through a restart into version $version, and closes only after the command ended',
  async ({ version }) => {
    const jobName = `build-${version}`
    onTestFinished(() => letGo({ hold: jobName }))
    await othrys.restart({ runnerVersion: 'before' })
    const titan = await othrys.titan()
    const worker = await startWorker({
      titan,
      key: 'background-command',
      brief: `Start a command and end the turn [job:${jobName}]`,
    })
    const { id: task } = await titan.task({ key: 'background-command' })
    const job = await until({
      what: 'the command to run',
      check: () => {
        try {
          return Number(readFileSync(
            inHome({ name: `${jobName}.pid` }),
            'utf8',
          )) || undefined
        } catch {
          return undefined
        }
      },
    })
    await until({
      what: 'the turn to end',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.sessionActivity === 'finished',
    })
    await othrys.restart({
      runnerVersion: version,
      restored: { id: titan.id },
    })
    const control = await startWorker({
      titan,
      key: 'idle-control',
      brief: 'Finish at once',
    })
    await gone({ pid: control.pid })
    expect(await alive({ pid: job })).toBe(true)
    expect(await alive({ pid: worker.pid })).toBe(true)
    expect(heard().filter(({ thread }) => thread === worker.thread)).toHaveLength(1)

    letGo({ hold: jobName })
    await gone({ pid: job })
    await gone({ pid: worker.pid })
  },
)

test(
  'an interrupted turn in an old runner retires when settled and the next message resumes its conversation',
  async () => {
    await othrys.restart({ runnerVersion: 'before' })
    const titan = await othrys.titan()
    const worker = await startWorker({
      titan,
      key: 'interrupted-old-runner',
      brief: 'Work through an upgrade until stopped [hold:old-runner-stop]',
    })
    await othrys.restart({
      runnerVersion: 'after',
      restored: { id: titan.id },
    })
    expect(await alive({ pid: worker.pid })).toBe(true)
    await titan.owner({
      args: [
        'task',
        'stop',
        'interrupted-old-runner',
      ],
    })
    await gone({ pid: worker.pid })
    await titan.owner({
      args: [
        'task',
        'send',
        'interrupted-old-runner',
        '--text',
        'Continue in the new runner',
        '--harness',
        'codex',
      ],
    })
    const next = await until({
      what: 'the message to resume in the new runner',
      check: () => heardWith({ text: 'Continue in the new runner' })[0],
    })
    expect(next.thread).toBe(worker.thread)
    expect(next.parent).not.toBe(worker.parent)
    expect(heardWith({ text: 'Continue in the new runner' })).toHaveLength(1)
    letGo({ hold: 'old-runner-stop' })
  },
)

const batches = ({ task }: { task: string }) => heardWith({ text: 'Granted tasks:' })
  .filter(({ input }) => input.includes(task) && input.includes('[hold:helper-batch]'))

const handedBack = ({ task }: { task: string }) => heardWith({ text: 'The routine helper handed back a batch' })
  .filter(({ input }) => input.includes(task))

const outcomes = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => {
  const recorded = loadTitan({ titanId: titan.id }).state.helper?.outcomes ?? []

  return recorded.filter(outcome => outcome.task === task).length
}

const helperAtWork = async ({ key }: { key: string }) => {
  const titan = await othrys.titan()
  await titan.owner({
    args: [
      'send',
      '--text',
      'Watch the workers',
    ],
  })
  await until({
    what: 'Titan to finish its first turn',
    check: () => loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.sessionActivity === 'finished',
  })
  await startWorker({
    titan,
    key,
    brief: 'Run the checks',
  })
  const { id: task } = await titan.task({ key })
  await workerLine({
    titan,
    key,
    line: 'blocked: A check is flaky [hold:helper-batch]',
  })
  const helper = await until({
    what: 'the helper to work on the report',
    check: () => batches({ task })[0],
  })

  return {
    titan,
    task,
    helper,
    earlier: outcomes({
      titan,
      task,
    }),
  }
}

test(
  'a helper batch that a restart cut ends with its agent and goes to Titan once',
  async () => {
    const {
      titan,
      task,
      helper,
    } = await helperAtWork({ key: 'restarted-helper' })
    await othrys.restart({ restored: { id: titan.id } })
    await gone({ pid: helper.pid })
    await until({
      what: 'Titan to be told of the batch',
      check: () => handedBack({ task })[0],
    })
    letGo({ hold: 'helper-batch' })
    await othrys.restart({ restored: { id: titan.id } })
    expect(handedBack({ task })).toHaveLength(1)
    expect(batches({ task })).toHaveLength(1)
  },
)

test(
  'a helper batch whose runner dies goes on once in a new runner and records its outcome once',
  async () => {
    const {
      titan,
      task,
      helper,
      earlier,
    } = await helperAtWork({ key: 'resumed-helper' })
    await stopRunner({
      othrys,
      pid: helper.parent,
    })
    const resumed = await until({
      what: 'the batch to go on in a new runner',
      check: () => batches({ task })[1],
    })
    expect(resumed.thread).toBe(helper.thread)
    expect(resumed.parent).not.toBe(helper.parent)
    expect(resumed.input).toContain('do not repeat an action you already took')
    letGo({ hold: 'helper-batch' })
    await until({
      what: 'the helper to record its outcome',
      check: () => outcomes({
        titan,
        task,
      }) > earlier,
    })
    expect(outcomes({
      titan,
      task,
    })).toBe(earlier + 1)
    expect(batches({ task })).toHaveLength(2)
    expect(handedBack({ task })).toEqual([])
  },
)

test(
  'a helper batch whose runner dies twice goes to Titan',
  async () => {
    const {
      titan,
      task,
      helper,
      earlier,
    } = await helperAtWork({ key: 'stopped-helper' })
    await stopRunner({
      othrys,
      pid: helper.parent,
    })
    const resumed = await until({
      what: 'the batch to go on in a new runner',
      check: () => batches({ task })[1],
    })
    await stopRunner({
      othrys,
      pid: resumed.parent,
    })
    await until({
      what: 'Titan to be told of the batch',
      check: () => handedBack({ task })[0],
    })
    letGo({ hold: 'helper-batch' })
    expect(outcomes({
      titan,
      task,
    })).toBe(earlier)
    expect(batches({ task })).toHaveLength(2)
  },
)
