#!/usr/bin/env node
// KEEP: As the real Codex, it takes a moment to end and refuses a conversation another process still has open.
// KEEP: A message with [hold:<name>] keeps its turn open until the test writes the file <home>/<name>; the tests rely on it.
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 10
const END_MS = 500
const home = process.env.OTHRYS_HOME
let threadId = randomUUID()
let transcript
let running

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

async function turn({
  id,
  text,
}) {
  const hold = /\[hold:([a-z-]+)\]/.exec(text)?.[1]

  while (hold && running === id && !existsSync(join(
    home,
    hold,
  ))) {
    await delay(POLL_MS)
  }

  const status = running === id ? 'completed' : 'interrupted'
  const answer = `Done with ${hold ?? 'it'}`

  if (status === 'completed') {
    record({
      type: 'response_item',
      payload: {
        type: 'message',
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
            id: randomUUID(),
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

function startTurn({ input }) {
  const id = randomUUID()
  const text = heard({ input })
  running = id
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
  }))

  return { turn: { id } }
}

const answers = {
  'config/read': () => ({ config: {} }),
  'thread/start': () => open({}),
  'thread/resume': ({ threadId: resumed }) => open({ resumed }),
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

createInterface({ input: process.stdin }).on(
  'line',
  line => {
    const request = JSON.parse(line)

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
