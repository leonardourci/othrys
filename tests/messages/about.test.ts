// Runs for: apps/server/cli, apps/server/messages, apps/server/workers
// Holds: a worker's report and Titan's message to a worker can say what they are about, a kind that is missing or does not exist is refused with the list, an ordinary update stays as it was written, a report of several lines is saved as one, a worker is asked to record what the owner decides with it, and an agent reads the decisions, learnings and open work of a card with one command.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { agentCli, startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { workerLine } from '../setup/worker-log.ts'

const KINDS = 'decision, learning, next, update'
const RECORD_ASK = 'record it in your next report with --about decision'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a worker says what its report is about, and a missing or unknown kind writes nothing',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'report-kinds' })
    const caller = titan.as({ session: worker })
    const report = ({ args }: { args: string[] }) => [
      'task',
      ...args,
    ]

    for (const args of [
      [
        'note',
        'Keep the old file',
        '--about',
        'decision',
      ],
      [
        'reply',
        'Learned: the list scrolls by itself',
        '--about',
        'learning',
      ],
      [
        'status',
        'done',
        'The longest list',
        '--about',
        'next',
      ],
      [
        'note',
        'Halfway through',
        '--about',
        'update',
      ],
    ]) {
      await caller.run({ args: report({ args }) })
    }

    const flagFirst = await agentCli({
      session: worker,
      titan,
      args: [
        'task',
        '--about',
        'decision',
        'note',
        'One feed',
      ],
    })
    expect(flagFirst.status).toBe(0)
    const unknown = await caller.refused({
      args: report({
        args: [
          'note',
          'I like it',
          '--about',
          'opinion',
        ],
      }),
    })
    expect(unknown.code).toBe('VALIDATION_ERROR')
    expect(unknown.help?.join(' ')).toContain(KINDS)
    const missing = await caller.refused({
      args: report({
        args: [
          'status',
          'done',
          'Finished',
        ],
      }),
    })
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect(missing.help?.join(' ')).toContain(KINDS)
    const wait = await caller.refused({
      args: report({
        args: [
          'status',
          'waiting',
          'Titan: the answer',
          '--about',
          'decision',
        ],
      }),
    })
    expect(wait.code).toBe('VALIDATION_ERROR')
    expect(readFileSync(
      join(
        worker.env.OTHRYS_TASK_DIR!,
        'worker.log',
      ),
      'utf8',
    ).trim()
      .split('\n')).toEqual([
      'note: Decision: Keep the old file',
      'reply: Learned: the list scrolls by itself',
      'done: Left to do: The longest list',
      'note: Halfway through',
      'note: Decision: One feed',
    ])
  },
)

test(
  'a report written over several lines reaches its card as one line, and an empty one is refused',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'long-report' })
    const caller = titan.as({ session: worker })
    const reply = ({ text }: { text: string }) => [
      'task',
      'reply',
      text,
      '--about',
      'decision',
    ]

    await caller.run({ args: reply({ text: 'Two things are ready:\n\n- the list\r\n- done: the search\n' }) })
    const blank = await caller.refused({ args: reply({ text: ' \n ' }) })
    expect(blank.code).toBe('VALIDATION_ERROR')
    expect(readFileSync(
      join(
        worker.env.OTHRYS_TASK_DIR!,
        'worker.log',
      ),
      'utf8',
    ).trim()
      .split('\n')).toEqual(['reply: Decision: Two things are ready: - the list - done: the search'])
  },
)

test(
  'Titan says what its message to a worker is about, and the worker reads it in the message',
  async () => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Run the work.' })
    const { worker } = await titan.startTask({ key: 'send-kinds' })
    const { id: task } = await titan.task({ key: 'send-kinds' })
    const caller = titan.as({ session: main })
    await caller.run({
      args: [
        'send',
        '--task',
        task,
        '--text',
        'the search field stays on its row',
        '--about',
        'decision',
      ],
    })
    await until({
      what: 'the worker to hear the decision',
      check: () => worker.received.some(text => text.includes('Decision: the search field stays on its row')),
    })
    const unknown = await caller.refused({
      args: [
        'send',
        '--task',
        task,
        '--text',
        'the colors',
        '--about',
        'opinion',
      ],
    })
    expect(unknown.help?.join(' ')).toContain(KINDS)
    const missing = await caller.refused({
      args: [
        'send',
        '--task',
        task,
        '--text',
        'the colors',
      ],
    })
    expect(missing.code).toBe('VALIDATION_ERROR')
    expect(missing.help?.join(' ')).toContain(KINDS)
    const otherPath = await caller.refused({
      args: [
        'task',
        'send',
        task,
        '--harness',
        'claude',
        '--text',
        'the colors',
      ],
    })
    expect(otherPath.help?.join(' ')).toContain(KINDS)
    const withoutTask = await caller.refused({
      args: [
        'send',
        '--text',
        'the colors',
        '--about',
        'decision',
      ],
    })
    expect(withoutTask.error).toContain('--about needs --task')
    expect(worker.received.some(text => text.includes('the colors'))).toBe(false)
  },
)

test(
  'a worker is asked to record what the owner decides with it, Titan\'s messages carry no such line, and the saved chat holds only the owner\'s words',
  async () => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Run the work.' })
    const { worker } = await titan.startTask({ key: 'owner-decides' })
    const { id: task } = await titan.task({ key: 'owner-decides' })
    const caller = titan.as({ session: main })
    const inputWith = ({ text }: { text: string }) => until({
      what: `the worker to read "${text}"`,
      check: () => worker.received.find(input => input.includes(text)),
    })
    const toWorker = [
      '--task',
      task,
      '--text',
    ]
    await titan.owner({
      args: [
        'send',
        ...toWorker,
        'Take the blue one',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        task,
        '--text',
        'And make it larger',
        '--harness',
        'claude',
      ],
    })

    for (const text of [
      'Take the blue one',
      'And make it larger',
    ]) {
      expect((await inputWith({ text })).split(RECORD_ASK)).toHaveLength(2)
    }

    await caller.run({
      args: [
        'send',
        ...toWorker,
        'Check the phone too',
        '--about',
        'update',
      ],
    })
    await caller.run({
      args: [
        'send',
        ...toWorker,
        'Check the tablet too',
        '--about',
        'update',
        '--harness',
        'claude',
      ],
    })

    for (const text of [
      'Check the phone too',
      'Check the tablet too',
    ]) {
      expect(await inputWith({ text })).not.toContain(RECORD_ASK)
    }

    const saved = await until({
      what: 'the chat of the task to be saved',
      check: () => {
        const rows = readFileSync(
          join(
            taskFolder({ task }),
            'task.log',
          ),
          'utf8',
        ).split('\n')
          .filter(row => row.includes('"kind":"owner"'))

        return rows.some(row => row.includes('And make it larger')) && rows.join('\n')
      },
    })
    expect(saved).not.toContain(RECORD_ASK)
  },
)

test(
  'an agent reads what was decided, learned and left to do on a card, and what its Activity shows besides',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'reads-activity' })
    const { id: task } = await titan.task({ key: 'reads-activity' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task,
        '--text',
        'Decision: only my way of writing',
      ],
    })

    for (const line of [
      'note: Decision: keep the old file',
      'note: Halfway through',
      'done: Finished. Learned: it scrolls. Left to do: the phone',
    ]) {
      await workerLine({
        titan,
        key: 'reads-activity',
        line,
      })
    }

    const read = async ({ flags = [] }: { flags?: string[] } = {}) => {
      const answer = await agentCli({
        session: worker,
        titan,
        args: [
          'task',
          'activity',
          task,
          ...flags,
        ],
      })
      expect(
        answer.status,
        JSON.stringify(answer.output),
      ).toBe(0)

      return (answer.output.entries as {
        kind: string
        text: string
      }[]).map(({
        kind,
        text,
      }) => `${kind}: ${text}`)
    }

    expect(await read({
      flags: [
        '--about',
        'decision,learning,next',
      ],
    })).toEqual([
      'learning: it scrolls.',
      'next: the phone',
      'decision: keep the old file',
    ])
    expect(await read()).toEqual(expect.arrayContaining([
      'status: Finished.',
      'status: Halfway through',
      'message: Decision: only my way of writing',
    ]))
    const unknown = await agentCli({
      session: worker,
      titan,
      args: [
        'task',
        'activity',
        task,
        '--about',
        'opinion',
      ],
    })
    expect(unknown.output.code).toBe('VALIDATION_ERROR')
    expect(unknown.output.help).toEqual(['--about takes one or more of decision,learning,next'])
  },
)
