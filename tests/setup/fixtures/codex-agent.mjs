#!/usr/bin/env node
// KEEP: What a message can ask for, by a word in brackets. The tests rely on these:
// [hold:<name>] keeps its turn open until the test writes the file <home>/<name>.
// [job:<name>] leaves a command running after its turn, with its process in <home>/<name>.pid, until <home>/<name> exists.
// [unwritten] is taken by a worker but never written down, and its turn never ends. Titan may quote it.
// While the file <home>/hold-turns exists, every turn stays open.
// While the file <home>/hold-openings exists, an agent that starts does not open; <home>/openings has the process of the last one.
// A turn that asks for the helper's outcomes ends with one for each task.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 10
const END_MS = 500
const CONTEXT_RESTORE_MS = 20_000
const home = process.env.OTHRYS_HOME
let threadId = randomUUID()
let transcript
let running
let contextRestored

const send = ({ message }) => process.stdout.write(`${JSON.stringify(message)}\n`)

const record = ({
  type,
  payload,
}) => appendFileSync(
  transcript,
  `${JSON.stringify({
    type,
    timestamp: new Date().toISOString(),
    payload,
  })}\n`,
)

const heard = ({ input }) => {
  const text = input.map(part => part.text ?? '').join('\n')
  appendFileSync(
    join(
      home,
      'heard.jsonl',
    ),
    `${JSON.stringify({
      input: text,
      thread: threadId,
      transcript,
      pid: process.pid,
      parent: process.ppid,
    })}\n`,
  )

  return text
}

const reportAsWorker = () => {
  if (process.env.OTHRYS_TASK_DIR) {
    appendFileSync(
      join(
        process.env.OTHRYS_TASK_DIR,
        'worker.log',
      ),
      'waiting: The next message\n',
    )
  }
}

const waitForFile = async ({
  name,
  while: goesOn = () => true,
}) => {
  while (goesOn() && !existsSync(join(
    home,
    name,
  ))) {
    await delay(POLL_MS)
  }
}

async function leaveJobRunning({
  name,
  turnId,
}) {
  const job = spawn(
    process.execPath,
    [
      '-e',
      'setInterval(() => {}, 1000)',
    ],
    { stdio: 'ignore' },
  )
  writeFileSync(
    join(
      home,
      `${name}.pid`,
    ),
    String(job.pid),
  )

  const report = ({ ...state }) => send({
    message: {
      method: 'item/completed',
      params: {
        threadId,
        turnId,
        item: {
          id: name,
          type: 'commandExecution',
          command: name,
          processId: String(job.pid),
          ...state,
        },
      },
    },
  })
  report({ status: 'inProgress' })
  await waitForFile({ name })
  job.kill()
  report({
    status: 'completed',
    exitCode: 0,
  })
}

const outcomes = ({ schema }) => JSON.stringify({
  outcomes: schema.properties.outcomes.items.properties.task.enum.map(task => ({
    task,
    audience: 'routine',
    silent: true,
    summary: 'Looked at it',
  })),
})

async function compactContext({ turnId }) {
  const restored = Promise.withResolvers()
  contextRestored = restored.resolve
  const item = {
    type: 'contextCompaction',
    id: randomUUID(),
  }
  record({
    type: 'compacted',
    payload: { message: 'Earlier context was compacted.' },
  })

  for (const method of [
    'item/started',
    'item/completed',
  ]) {
    send({
      message: {
        method,
        params: {
          threadId,
          turnId,
          item,
        },
      },
    })
  }

  let timeout

  try {
    return await Promise.race([
      restored.promise,
      new Promise((
        _,
        reject,
      ) => {
        timeout = setTimeout(
          () => reject(new Error('Memory did not arrive after compaction')),
          CONTEXT_RESTORE_MS,
        )
      }),
    ])
  } finally {
    clearTimeout(timeout)
    contextRestored = undefined
  }
}

async function turn({
  id,
  text,
  outputSchema,
}) {
  const hold = /\[hold:([a-z-]+)\]/.exec(text)?.[1]
  const job = /\[job:([a-z-]+)\]/.exec(text)?.[1]
  const compact = /\[compact:([a-z-]+)\]/.exec(text)?.[1]
  let restoredMemory

  if (compact) {
    await waitForFile({
      name: compact,
      while: () => running === id,
    })

    if (running === id) {
      restoredMemory = await compactContext({ turnId: id })
    }
  }

  if (job) {
    void leaveJobRunning({
      name: job,
      turnId: id,
    })
  }

  if (hold) {
    await waitForFile({
      name: hold,
      while: () => running === id,
    })
  }

  while (running === id && existsSync(join(
    home,
    'hold-turns',
  ))) {
    await delay(POLL_MS)
  }

  const status = running === id ? 'completed' : 'interrupted'
  let answer = `Done with ${hold ?? 'it'}`

  if (outputSchema) {
    answer = outcomes({ schema: outputSchema })
  } else if (compact) {
    const badge = restoredMemory?.match(/Project badge is ([^\n]+)/)?.[1] ?? 'UNKNOWN'
    answer = `Remembered badge: ${badge}`
  }

  if (status === 'completed') {
    reportAsWorker()
    const messageId = `msg_${randomUUID()}`
    record({
      type: 'response_item',
      payload: {
        type: 'message',
        id: messageId,
        role: 'assistant',
        phase: 'final_answer',
        content: [
          {
            type: 'output_text',
            text: answer,
          },
        ],
      },
    })
    send({
      message: {
        method: 'item/completed',
        params: {
          threadId,
          turnId: id,
          item: {
            id: messageId,
            type: 'agentMessage',
            text: answer,
          },
        },
      },
    })
  }

  record({
    type: 'event_msg',
    payload: { type: 'task_complete' },
  })
  send({
    message: {
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id,
          status,
        },
      },
    },
  })
}

const alive = ({ pid }) => {
  try {
    process.kill(
      pid,
      0,
    )

    return true
  } catch {
    return false
  }
}

function open({ resumed }) {
  threadId = resumed ?? threadId
  transcript = join(
    process.env.CODEX_HOME,
    'sessions',
    `${threadId}.jsonl`,
  )
  mkdirSync(
    dirname(transcript),
    { recursive: true },
  )
  const writer = `${transcript}.writer`

  if (existsSync(writer) && alive({
    pid: Number(readFileSync(
      writer,
      'utf8',
    )),
  })) {
    throw new Error(`thread ${threadId} already has an active writer`)
  }

  writeFileSync(
    writer,
    String(process.pid),
  )

  return {
    thread: {
      id: threadId,
      path: transcript,
    },
  }
}

function startTurn({
  input,
  outputSchema,
}) {
  const id = randomUUID()
  const text = heard({ input })
  running = id

  if (process.env.OTHRYS_TASK_DIR && text.includes('[unwritten]')) {
    return { turn: { id } }
  }

  record({
    type: 'event_msg',
    payload: { type: 'task_started' },
  })
  record({
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: input,
    },
  })
  setImmediate(() => turn({
    id,
    text,
    outputSchema,
  }))

  return { turn: { id } }
}

const answers = {
  'config/read': () => ({ config: {} }),
  'skills/list': () => ({ data: [] }),
  'thread/start': () => open({}),
  'thread/resume': ({ threadId: resumed }) => open({ resumed }),
  'thread/inject_items': ({ items }) => {
    for (const item of items) {
      record({
        type: 'response_item',
        payload: item,
      })
    }

    contextRestored?.(items.flatMap(item => item.content ?? []).map(part => part.text ?? '')
      .join('\n'))

    return {}
  },
  'turn/start': startTurn,
  'turn/steer': ({ input }) => {
    heard({ input })

    return {}
  },
  'turn/interrupt': () => {
    running = undefined

    return {}
  },
}

const answer = ({ request }) => {
  try {
    return { result: answers[request.method]?.(request.params) ?? {} }
  } catch (error) {
    return {
      error: {
        code: -32600,
        message: error.message,
      },
    }
  }
}

process.on(
  'SIGTERM',
  () => setTimeout(
    () => process.exit(),
    END_MS,
  ),
)

const waitToOpen = async () => {
  const held = () => existsSync(join(
    home,
    'hold-openings',
  ))

  if (held()) {
    writeFileSync(
      join(
        home,
        'openings',
      ),
      String(process.pid),
    )
  }

  while (held()) {
    await delay(POLL_MS)
  }
}

createInterface({ input: process.stdin }).on(
  'line',
  async line => {
    const request = JSON.parse(line)

    if (request.method === 'initialize') {
      await waitToOpen()
    }

    if (request.id !== undefined) {
      send({
        message: {
          id: request.id,
          ...answer({ request }),
        },
      })
    }
  },
)
