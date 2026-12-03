import { appendFileSync } from 'node:fs'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { workerLine, workerLogFile } from './setup/worker-log.ts'
import { loadTitan } from '#app/store.ts'

const MINUTE = 60_000
const FOUR_HOURS = 4 * 60 * MINUTE
const STALL_MS = 1000

let othrys: Othrys
let stallClockOffsetMs = 0
let stallPolls = 0

beforeAll(async () => {
  othrys = await startOthrys({
    stallDelay: STALL_MS,
    stallNow: () => {
      stallPolls++

      return Date.now() + stallClockOffsetMs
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

const mentions = ({
  received,
  text,
}: {
  received: string[]
  text: string
}) => received.filter(message => message.includes(text)).length

const watchedTitan = async () => {
  stallClockOffsetMs = 0
  const titan = await othrys.titan()
  await titan.owner({
    args: [
      'settings',
      'set',
      '--json',
      '{"reviewMinutes":1}',
    ],
  })
  const main = await titan.chat({ text: 'Watch the workers.' })
  await until({
    what: 'the first turn to finish',
    check: () => main.answered === 1,
  })

  return {
    titan,
    main,
  }
}

const stoppedLine = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => async () => {
  const { id } = await titan.task({ key })

  return `(othrys-task:${id}) stopped: the worker stopped without writing to its worker.log`
}

test(
  'a worker that stops without a final line wakes Titan once, again at each recheck while unchanged, and no more once it reports done',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { worker } = await titan.startTask({ key: 'silent' })
    const stopped = await stoppedLine({
      titan,
      key: 'silent',
    })()

    await until({
      what: 'Titan to hear that the worker stopped',
      check: () => mentions({
        received: main.received,
        text: stopped,
      }) === 1,
    })
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: stopped,
    })).toBe(1)
    expect(worker.stopReminders).toHaveLength(1)

    stallClockOffsetMs += MINUTE
    await until({
      what: 'the recheck a minute later',
      check: () => main.received.some(message => message.includes(`${stopped} (alarm 2)`)),
    })

    await workerLine({
      titan,
      key: 'silent',
      line: 'done: Export written',
    })
    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('declared: done: Export written')),
    })
    stallClockOffsetMs += 2 * MINUTE
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: stopped,
    })).toBe(2)
  },
)

test(
  'a declared wait is rechecked at its time or after 4 hours, whichever is sooner, then every 4 hours, and the next line ends it',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.startTask({ key: 'polling' })
    await titan.startTask({ key: 'release' })
    const task = await titan.task({ key: 'polling' })
    const release = await titan.task({ key: 'release' })
    const ended = ({ id }: { id: string }) => `(othrys-task:${id}) wait ended:`
    await workerLine({
      titan,
      key: 'polling',
      line: 'waiting: CI on the export pull request until 5',
    })
    await workerLine({
      titan,
      key: 'release',
      line: 'waiting: the release window until 600',
    })
    stallClockOffsetMs += STALL_MS
    await observeStallPolls()
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) `))).toBe(false)

    stallClockOffsetMs += 5 * MINUTE
    await until({
      what: 'Titan to recheck the declared wait',
      check: () => main.received.some(message => message.includes(
        `(othrys-task:${task.id}) wait ended: the worker said "waiting: CI on the export pull request until 5" and has written nothing since`,
      )),
    })

    stallClockOffsetMs += MINUTE
    await observeStallPolls()
    const ownerMessage = 'Anything due?'
    await titan.chat({ text: ownerMessage })
    await until({
      what: 'Titan to receive the owner message after the stall polls',
      check: () => main.received.some(message => message.includes(ownerMessage)),
    })
    expect(mentions({
      received: main.received,
      text: ended({ id: task.id }),
    })).toBe(1)
    expect(mentions({
      received: main.received,
      text: ended({ id: release.id }),
    })).toBe(0)

    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":0}',
      ],
    })
    stallClockOffsetMs = FOUR_HOURS + STALL_MS
    await until({
      what: 'the first recheck of the long wait at the 4-hour cap',
      check: () => mentions({
        received: main.received,
        text: ended({ id: release.id }),
      }) === 1,
    })
    expect(mentions({
      received: main.received,
      text: ended({ id: task.id }),
    })).toBe(1)

    stallClockOffsetMs += 6 * MINUTE
    await until({
      what: 'the short wait to repeat four hours after its first recheck',
      check: () => mentions({
        received: main.received,
        text: ended({ id: task.id }),
      }) === 2,
    })

    await workerLine({
      titan,
      key: 'polling',
      line: 'note: CI passed, checking the preview',
    })
    await until({
      what: 'the stopped-worker check to take over from the ended wait',
      check: () => main.received.some(message => message.includes(
        `(othrys-task:${task.id}) stopped: the worker stopped after "note: CI passed, checking the preview"`,
      )),
    })
  },
)

test(
  'a working worker that shows no progress is escalated with a count, then asks Titan for a deep look',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = titan.folder({ name: 'busy' })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for busy'),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Task busy',
        '--key',
        'busy',
        '--folder',
        folder,
        '--brief',
        'Brief for busy',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'busy',
      ],
    })
    const task = await titan.task({ key: 'busy' })
    const quiet = `(othrys-task:${task.id}) quiet: the worker has been working with no sign of life`

    await until({
      what: 'the first quiet alarm',
      check: () => mentions({
        received: main.received,
        text: quiet,
      }) === 1,
    })

    for (const alarm of [
      2,
      3,
    ]) {
      stallClockOffsetMs += STALL_MS * 2 ** alarm
      await until({
        what: `quiet alarm ${alarm}`,
        check: () => main.received.some(message => message.includes(quiet) && message.includes(`(alarm ${alarm}`)),
      })
    }

    const third = main.received.find(message => message.includes(quiet) && message.includes('(alarm 3'))
    expect(third).toContain('read its transcript and check its processes before nudging it again')
    const second = main.received.find(message => message.includes(quiet) && message.includes('(alarm 2'))
    expect(second).toEqual(expect.not.stringContaining('read its transcript'))
  },
)

test(
  'the routine helper takes a stopped worker and Titan is not woken for it',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Task routine-stop',
        '--key',
        'routine-stop',
        '--folder',
        titan.folder({ name: 'routine-stop' }),
      ],
    })
    const task = await titan.task({ key: 'routine-stop' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes(`othrys-task:${task.id}`),
      reply: JSON.stringify({
        outcomes: [
          {
            task: task.id,
            status: 'still_waiting',
            summary: 'Nudged the worker to report.',
          },
        ],
      }),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'routine-stop',
      ],
    })

    const granted = await until({
      what: 'the helper to take the stopped worker',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.helper?.runs ?? {})
        .find(run => run.tasks.includes(task.id)),
    })
    expect(granted).toBeDefined()
    await observeStallPolls()
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
  },
)

const REMINDER = 'You are ending your turn without a final line in '

const createTask = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      folder,
      '--brief',
      `Brief for ${key}`,
    ],
  })

  return folder
}

test(
  'a Claude worker ending its turn without a final line is sent back once to write one, and that line keeps Titan asleep',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'reminded',
    })
    const log = await workerLogFile({
      titan,
      key: 'reminded',
    })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for reminded'),
      reminded: async () => appendFileSync(
        log,
        'done: Export written\n',
      ),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'reminded',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker to end its reminded turn',
      check: () => worker.answered === 1,
    })
    expect(worker.stopReminders).toEqual([expect.stringContaining(`${REMINDER}${log}`)])
    expect(worker.stopReminders?.[0]).toContain('done: <summary>, needs-you: <question>, blocked: <why>, or waiting: <what>')

    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('declared: done: Export written')),
    })
    const task = await titan.task({ key: 'reminded' })
    stallClockOffsetMs += 2 * STALL_MS
    await observeStallPolls()
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
  },
)

test(
  'a worker that writes its final line just before it stops is not sent back',
  async () => {
    const { titan } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'reported',
    })
    const turn = othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for reported'),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'reported',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    appendFileSync(
      await workerLogFile({
        titan,
        key: 'reported',
      }),
      'done: Export written\n',
    )
    turn.release()
    await until({
      what: 'the worker to end its turn',
      check: () => worker.answered === 1,
    })
    expect(worker.stopReminders).toEqual([])
  },
)

test(
  'a turn the owner started in the worker chat ends without a reminder',
  async () => {
    const { titan } = await watchedTitan()
    const { worker } = await titan.startTask({ key: 'chatted' })
    expect(worker.stopReminders).toHaveLength(1)

    await titan.owner({
      args: [
        'reply',
        'chatted',
        '--text',
        'Which file are you on?',
      ],
    })
    await until({
      what: 'the worker to answer the owner',
      check: () => worker.answered === 2,
    })
    expect(worker.stopReminders).toHaveLength(1)
  },
)

test(
  'a Codex worker ending its turn without a final line gets one follow-up turn, and the stopped alarm stays the backstop',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'codex-silent',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'codex-silent',
        '--harness',
        'codex',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    const task = await titan.task({ key: 'codex-silent' })
    await until({
      what: 'Titan to hear that the reminded worker stopped',
      check: () => main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`)),
    })
    expect(worker.received).toHaveLength(2)
    expect(worker.received[1]).toContain(REMINDER)
    expect(worker.answered).toBe(2)
  },
)
