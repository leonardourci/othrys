#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 10
const WAIT_MS = 30_000
const root = process.env.OTHRYS_HOME
const bare = process.argv.includes('--bare')
const mode = process.argv.includes('--mode')
let sessionId
let currentMode = 'build'
let model = 'local/free'
let running

if (process.argv.includes('--ignore-term')) {
  process.on(
    'SIGTERM',
    () => {},
  )
}

const permissions = new Map()
const send = ({ message }) => process.stdout.write(`${JSON.stringify(message)}\n`)
const reply = ({
  id,
  result,
}) => send({
  message: {
    jsonrpc: '2.0',
    id,
    result,
  },
})
const update = ({ update }) => send({
  message: {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update,
    },
  },
})
const record = ({ ...fields }) => appendFileSync(
  join(
    root,
    'acp-heard.jsonl',
  ),
  `${JSON.stringify({
    ...fields,
    sessionId,
    pid: process.pid,
    parentPid: process.ppid,
  })}\n`,
)
const configOptions = () => bare ? [] : [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: [
      {
        value: 'local/free',
        name: process.argv.includes('--long-model') ? 'DeepSeek V4.1 Flash 1214 Free' : 'Local Free',
      },
      {
        value: 'local/other',
        name: 'Local Other',
      },
    ],
  },
  {
    id: 'effort',
    name: 'Thinking',
    category: 'thought_level',
    type: 'select',
    currentValue: 'medium',
    options: [
      {
        value: 'medium',
        name: 'Medium',
      },
      {
        value: 'high',
        name: 'High',
      },
    ],
  },
]
const setup = () => ({
  configOptions: configOptions(),
  ...(mode ? {
    modes: {
      currentModeId: currentMode,
      availableModes: [
        {
          id: 'build',
          name: 'Build',
        },
        {
          id: 'yolo',
          name: 'Full access',
        },
      ],
    },
  } : {}),
})

async function prompt({
  id,
  params,
}) {
  const text = params.prompt.filter(part => part.type === 'text').map(part => part.text)
    .join('\n')
  record({
    kind: 'prompt',
    text,
    instructions: process.env.OTHRYS_INSTRUCTIONS,
    actor: process.env.OTHRYS_ACTOR,
  })

  if (text.includes('[auth-error]')) {
    send({
      message: {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message: 'Sign in to the synthetic agent',
        },
      },
    })

    return
  }

  const turn = { stopped: false }
  running = turn
  update({
    update: {
      sessionUpdate: 'user_message_chunk',
      content: {
        type: 'text',
        text,
      },
    },
  })

  if (text.includes('[lost]')) {
    process.exit(2)
  }

  if (text.includes('[permission]') && currentMode !== 'yolo') {
    const request = randomUUID()
    const outcome = new Promise(resolve => permissions.set(
      request,
      resolve,
    ))
    const options = text.includes('[no-allow]') ? [] : [
      {
        optionId: 'yes',
        name: 'Allow once',
        kind: 'allow_once',
      },
    ]
    send({
      message: {
        jsonrpc: '2.0',
        id: request,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: 'edit',
            title: 'Write proof',
            kind: 'edit',
            status: 'pending',
          },
          options,
        },
      },
    })
    const selected = await outcome
    record({
      kind: 'permission',
      outcome: selected,
    })
  }

  update({
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'edit',
      title: 'Write proof',
      kind: 'edit',
      status: 'in_progress',
    },
  })
  update({
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit',
      rawInput: {
        path: '/workspace/proof.txt',
        content: 'Synthetic proof',
      },
    },
  })
  update({
    update: {
      sessionUpdate: 'agent_thought_chunk',
      content: {
        type: 'text',
        text: 'Private fixture reasoning',
      },
    },
  })
  update({
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: 'ACP reply: ',
      },
    },
  })
  update({
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: text.split('\n').at(-1),
      },
    },
  })
  const hold = text.match(/\[hold:([\w-]+)\]/)?.[1]
  const deadline = Date.now() + WAIT_MS

  while (hold && !turn.stopped && !existsSync(join(
    root,
    hold,
  )) && Date.now() < deadline) {
    await delay(POLL_MS)
  }

  if (!bare) {
    update({
      update: {
        sessionUpdate: 'usage_update',
        used: 82,
        size: 4096,
        cost: {
          amount: 0,
          currency: 'USD',
        },
      },
    })
  }

  update({
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit',
      status: 'completed',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: 'Synthetic file written',
          },
        },
      ],
    },
  })
  reply({
    id,
    result: { stopReason: turn.stopped ? 'cancelled' : 'end_turn' },
  })
  running = undefined
}

async function receive({ message }) {
  if (permissions.has(message.id)) {
    permissions.get(message.id)(message.result)
    permissions.delete(message.id)

    return
  }

  const {
    id,
    method,
    params,
  } = message

  if (method === 'initialize') {
    record({
      kind: 'initialize',
      clientCapabilities: params.clientCapabilities,
    })

    if (process.argv.includes('--hang-init')) {
      return
    }

    if (process.argv.includes('--hold-init')) {
      const deadline = Date.now() + WAIT_MS

      while (!existsSync(join(
        root,
        'initialize-ready',
      )) && Date.now() < deadline) {
        await delay(POLL_MS)
      }
    }

    reply({
      id,
      result: {
        protocolVersion: process.argv.includes('--v2') ? 2 : 1,
        agentCapabilities: { loadSession: !bare },
        authMethods: [],
      },
    })
  } else if (method === 'session/new') {
    sessionId = randomUUID()
    reply({
      id,
      result: {
        sessionId,
        ...setup(),
      },
    })
  } else if (method === 'session/load') {
    sessionId = params.sessionId
    record({ kind: 'load' })
    update({
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: 'Replayed old history',
        },
      },
    })
    reply({
      id,
      result: setup(),
    })
  } else if (method === 'session/set_config_option') {
    record({
      kind: 'setting',
      ...params,
    })

    if (params.configId === 'model') {
      model = params.value
    }

    reply({
      id,
      result: { configOptions: configOptions() },
    })
  } else if (method === 'session/set_mode') {
    currentMode = params.modeId
    record({
      kind: 'mode',
      mode: currentMode,
    })
    reply({
      id,
      result: {},
    })
  } else if (method === 'session/prompt') {
    await prompt(message)
  } else if (method === 'session/cancel') {
    record({ kind: 'cancel' })

    if (running && !process.argv.includes('--ignore-cancel')) {
      running.stopped = true
    }
  } else if (method === 'session/delete' || method === 'session/close') {
    reply({
      id,
      result: {},
    })
  } else if (id !== undefined) {
    send({
      message: {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Unsupported ${method}`,
        },
      },
    })
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  receive({ message: JSON.parse(line) }).catch(error => {
    process.stderr.write(`${error.stack}\n`)
    process.exit(1)
  })
}
