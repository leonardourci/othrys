// Runs for: apps/server/agents, apps/server/runner, apps/server/accounts, apps/server/workers, apps/server/settings, apps/server/memory, apps/server/titan
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { memoryPath } from '#memory/files.ts'
import { commandProvider } from '#agents/command-provider.ts'
import { providerAsksOthrys } from '#agents/provider.ts'
import { acpModels, acpSessions } from '#agents/acp.ts'
import { readAcpTranscript, readAcpUsage } from '#agents/acp-transcript.ts'
import { readAction } from '#chat/transcript-calls.ts'
import { readConversation } from '#agents/transcripts.ts'
import { writeClaudeSession } from '#agents/claude-writer.ts'
import type { CommandAgent, HostedEvent, HostedSession, TurnOutcome, TranscriptUsageReader } from '#agents/provider.ts'
import { inbox } from '#messages/update-queue.ts'
import { loadTitan } from '#store/store.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { alive, gone, health } from '../setup/runner-agents.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys
const fixture = join(
  import.meta.dirname,
  '..',
  'setup',
  'fixtures',
  'acp-agent.mjs',
)
const definition = ({ flags = [] }: { flags?: string[] } = {}): CommandAgent => ({
  label: 'Synthetic ACP',
  transport: 'acp',
  models: ['default'],
  command: [
    process.execPath,
    fixture,
    ...flags,
  ],
})

const heard = (): {
  kind: string
  text?: string
  sessionId: string
  pid: number
  outcome?: unknown
  actor?: string
  instructions?: string
  mode?: string
}[] => {
  const path = join(
    process.env.OTHRYS_HOME!,
    'acp-heard.jsonl',
  )

  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ).trim()
    .split('\n')
    .map(line => JSON.parse(line)) : []
}

beforeAll(async () => {
  othrys = await startOthrys({ stopGrace: 100 })
  editSettings({
    change: ({ document }) => {
      document.global.agents = { acp: definition() }
    },
  })
})

const factory = acpSessions({ stopGrace: 100 })

async function session({
  flags,
  previous,
}: {
  flags?: string[]
  previous?: HostedSession
} = {}) {
  const env = {
    ...process.env,
    OTHRYS_AGENT_HOME: join(
      process.env.OTHRYS_HOME!,
      'acp-test',
    ),
  }
  const opened = await factory.open({
    cwd: process.env.OTHRYS_HOME!,
    env,
    settings: { model: 'default' },
    instructions: 'Synthetic worker instructions',
    commandAgent: definition({ flags }),
    signal: new AbortController().signal,
    ...(previous ? {
      agent: {
        provider: 'agent',
        sessionId: previous.id,
        transcriptPath: previous.path,
      },
    } : {}),
  })
  onTestFinished(() => opened.close())
  const input = inbox()
  const events: HostedEvent[] = []
  const reading = (async () => {
    const messages = async function* () {
      for await (const message of input) {
        yield {
          id: message.id!,
          text: message.text,
          images: [],
        }
      }
    }

    for await (const event of opened.run({ input: messages() })) {
      events.push(event)
    }
  })()
  onTestFinished(async () => {
    input.end()
    await opened.close()
    await reading
  })

  return {
    opened,
    events,
    send({ text }: { text: string }) {
      const id = randomUUID()
      input.push({
        id,
        text,
      })

      return id
    },
    async finished({ id }: { id: string }) {
      return await until({
        what: 'the ACP turn to end',
        check: () => events.find((event): event is {
          type: 'turn-ended'
          outcome: TurnOutcome
        } =>
          typeof event === 'object' && event.type === 'turn-ended' && event.outcome.inputIds.includes(id)),
      })
    },
  }
}

test(
  'ACP streams tools and text, answers permission requests, selects models, and reloads without replaying history',
  async () => {
    const env = {
      ...process.env,
      OTHRYS_AGENT_HOME: join(
        process.env.OTHRYS_HOME!,
        'model-probe',
      ),
    }
    const models = await acpModels({
      cwd: process.env.OTHRYS_HOME!,
      env,
      commandAgent: definition(),
    })
    expect(models).toMatchObject([
      {
        value: 'local/free',
        label: 'Local Free',
        isDefault: true,
        efforts: [
          'medium',
          'high',
        ],
      },
      { value: 'local/other' },
    ])
    const first = await session()
    await first.opened.set({
      setting: 'model',
      value: 'local/other',
    })
    const id = first.send({ text: '[permission] proof' })
    const end = await first.finished({ id })
    expect(end.outcome.status).toBe('completed')
    expect(end.outcome.assistant.map(message => message.text).join('')).toBe('ACP reply: [permission] proof')
    expect(end.outcome.usage).toMatchObject({
      used: 82,
      window: 4096,
      cost: 0,
    })
    expect(first.events).toContainEqual(expect.objectContaining({
      type: 'tool',
      tool: 'Write proof',
      running: true,
    }))
    expect(heard().some(row => row.kind === 'permission' && JSON.stringify(row.outcome).includes('yes'))).toBe(true)
    const before = heard().findLast(row => row.kind === 'prompt')!
    await first.opened.close()
    await gone({ pid: before.pid })
    const next = await session({ previous: first.opened })
    const followup = next.send({ text: 'Follow up' })
    await next.finished({ id: followup })
    const after = heard().findLast(row => row.kind === 'prompt')!
    expect(after.sessionId).toBe(before.sessionId)
    expect(after.pid).not.toBe(before.pid)
    const transcript = readFileSync(
      next.opened.path!,
      'utf8',
    )
    expect(readAction({ lines: transcript.trim().split('\n') }).action).toMatchObject({
      done: true,
      calls: [expect.objectContaining({ tool: 'edit' })],
    })
    const usage: TranscriptUsageReader = {
      rows: [],
      messages: new Map(),
      previousTotal: 0,
      tasks: [],
      current: {},
    }
    const raw = transcript.trim().split('\n')
      .map(line => JSON.parse(line))

    for (const value of raw) {
      readAcpUsage({
        reader: usage,
        value,
      })
    }

    expect(usage.current).toEqual({
      used: 82,
      window: 4096,
      cost: 0,
    })
    expect(usage.rows).toEqual([])
    const conversation = readConversation({ records: raw })
    const exported = writeClaudeSession({
      context: conversation.context,
      budget: 8000,
      cwd: process.env.OTHRYS_HOME!,
      folder: join(
        process.env.OTHRYS_HOME!,
        'exported-claude',
      ),
    })
    expect(exported?.skipped).not.toContain('tool calls without an adjacent result')
    expect(readFileSync(
      exported!.path,
      'utf8',
    )).toContain('/workspace/proof.txt')
    expect(readFileSync(
      exported!.path,
      'utf8',
    )).toContain('Synthetic file written')
    expect(readFileSync(
      exported!.path,
      'utf8',
    )).toContain('tool_result')
    expect(transcript).not.toContain('Replayed old history')
    expect(transcript).not.toContain('Private fixture reasoning')
    const records = transcript.trim().split('\n')
      .map(line => readAcpTranscript({ record: JSON.parse(line) }))
      .filter(Boolean)
    expect(records.flatMap(record => record!.messages).map(message => message.text)).toEqual([
      '[permission] proof',
      'ACP reply: [permission] proof',
      'Follow up',
      'ACP reply: Follow up',
    ])
  },
)

test(
  'a native full-access mode settles permissions without a request and a permission without an allow option is cancelled',
  async () => {
    const native = await session({ flags: ['--mode'] })
    const id = native.send({ text: '[permission] native access' })
    await native.finished({ id })
    const row = heard().findLast(row => row.kind === 'prompt')!
    expect(heard().filter(item => item.pid === row.pid)
      .some(item => item.kind === 'mode' && item.mode === 'yolo')).toBe(true)
    expect(heard().filter(item => item.pid === row.pid && item.kind === 'permission')).toEqual([])
    const fallback = await session()
    const cancelled = fallback.send({ text: '[permission] [no-allow] cancel permission' })
    await fallback.finished({ id: cancelled })
    expect(heard().findLast(row => row.kind === 'permission')?.outcome).toEqual({ outcome: { outcome: 'cancelled' } })
  },
)

test(
  'ACP queues a follow-up until the turn ends, Stop drops queued input, and the same process accepts the next message',
  async () => {
    const opened = await session()
    const first = opened.send({ text: 'First [hold:queue]' })
    await until({
      what: 'the held turn to start',
      check: () => heard().find(row => row.text?.includes('First [hold:queue]')),
    })
    const queued = opened.send({ text: 'Second after the held turn' })
    await until({
      what: 'the second input to queue',
      check: () => opened.events.some(event => typeof event === 'object' && event.type === 'input' && event.receipt.inputId === queued),
    })
    expect(heard().some(row => row.text?.includes('Second after the held turn'))).toBe(false)
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'queue',
      ),
      '',
    )
    await opened.finished({ id: first })
    await opened.finished({ id: queued })
    const stopped = opened.send({ text: 'Stop this [hold:stopping]' })
    await until({
      what: 'the stopped turn to start',
      check: () => heard().find(row => row.text?.includes('Stop this')),
    })
    const dropped = opened.send({ text: 'Do not run this queued message' })
    await until({
      what: 'the cancelled input to queue',
      check: () => opened.events.some(event => typeof event === 'object' && event.type === 'input' && event.receipt.inputId === dropped),
    })
    await opened.opened.interrupt({ cancelQueued: true })
    expect((await opened.finished({ id: stopped })).outcome.status).toBe('interrupted')
    expect(opened.events).toContainEqual({
      type: 'input',
      receipt: {
        inputId: dropped,
        phase: 'refused',
        stopped: true,
      },
    })
    const next = opened.send({ text: 'Go on after Stop' })
    await opened.finished({ id: next })
    const own = heard().filter(row => row.text?.includes('First [hold:queue]') || row.text?.endsWith('Go on after Stop'))
    expect(own).toHaveLength(2)
    expect(own[1]!.pid).toBe(own[0]!.pid)
    expect(heard().some(row => row.text?.includes('Do not run this queued message'))).toBe(false)
  },
)

test(
  'an agent without usage or session loading still runs and resumes from recent conversation context',
  async () => {
    const first = await session({ flags: ['--bare'] })
    const id = first.send({ text: 'Remember the blue bird' })
    const end = await first.finished({ id })
    expect(end.outcome.usage).toBeUndefined()
    const before = heard().findLast(row => row.kind === 'prompt')!
    await first.opened.close()
    const next = await session({
      flags: ['--bare'],
      previous: first.opened,
    })
    const again = next.send({ text: 'Continue with what I said' })
    await next.finished({ id: again })
    const after = heard().findLast(row => row.kind === 'prompt')!
    expect(after.sessionId).not.toBe(before.sessionId)
    expect(after.text).toContain('Remember the blue bird')
  },
)

test(
  'an authentication refusal never confirms the input and an unsupported ACP version fails before prompting',
  async () => {
    const opened = await session()
    const id = opened.send({ text: '[auth-error]' })
    await until({
      what: 'the auth refusal to arrive',
      check: () => opened.events.some(event => typeof event === 'object' && event.type === 'input' && event.receipt.inputId === id && event.receipt.phase === 'refused'),
    })
    expect(opened.events.some(event => typeof event === 'object' && event.type === 'input' && event.receipt.inputId === id && event.receipt.phase === 'confirmed')).toBe(false)
    await until({
      what: 'the error to be saved',
      check: () => readFileSync(
        opened.opened.path!,
        'utf8',
      ).includes('Sign in to the synthetic agent'),
    })
    await expect(session({ flags: ['--v2'] })).rejects.toThrow('ACP protocol 2 is unsupported')
  },
)

test(
  'ACP workers keep their brief and tools through an Othrys restart, stay stopped after Stop, and reload after a runner is lost',
  async () => {
    editSettings({
      change: ({ document }) => {
        document.global.agentsInRunner = true
      },
    })
    await othrys.restart()
    const titan = await othrys.titan()
    const key = 'acp-worker'
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        key,
        '--title',
        'ACP worker',
        '--brief',
        'Keep working [hold:worker]',
        '--folder',
        titan.folder({ name: key }),
        '--account',
        'agent:acp',
      ],
    })
    const worker = await until({
      what: 'the ACP worker to hear its brief',
      check: () => heard().find(row => row.kind === 'prompt' && row.text?.includes('Keep working [hold:worker]')),
    })
    expect(worker.text).toContain('worker.log')
    expect(worker.text).toContain('<othrys-worker task=')
    expect(worker.instructions).toBeTruthy()
    expect(worker.text).toContain(worker.instructions)
    expect(worker.actor).toMatch(/^worker:/)
    const { id: task } = await titan.task({ key })
    await othrys.restart({ restored: { id: titan.id } })
    expect(await alive({ pid: worker.pid })).toBe(true)
    await titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        'A message while working',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'stop',
        key,
      ],
    })
    await until({
      what: 'the ACP worker to be stopped',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.sessionActivity === 'interrupted',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(loadTitan({ titanId: titan.id }).state.cards[task]?.sessionActivity).toBe('interrupted')
    await titan.owner({
      args: [
        'task',
        'send',
        key,
        '--harness',
        'agent',
        '--account',
        'agent:acp',
        '--text',
        'Finish after Stop',
      ],
    })
    await until({
      what: 'the ACP worker to hear a follow-up',
      check: () => heard().find(row => row.text?.endsWith('Finish after Stop')),
    })
    await until({
      what: 'the ACP worker to finish',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.sessionActivity === 'finished',
    })
    const page = await titan.page()
    const chat = await page.send({
      name: 'thread',
      args: [key],
    })
    expect(JSON.stringify(chat)).toContain('ACP reply: Finish after Stop')
    const messages = (chat as { thread: { entries: { text?: string }[] } }).thread.entries.map(entry => entry.text).join('\n')
    expect(messages).not.toContain('<othrys-worker')
    const transcript = loadTitan({ titanId: titan.id }).state.cards[task]!.agent!.transcriptPath!
    const saved = readFileSync(
      transcript,
      'utf8',
    ).trim()
      .split('\n')
      .flatMap(line => readAcpTranscript({ record: JSON.parse(line) })?.messages ?? [])
      .map(message => message.text)
      .join('\n')
    expect(saved).toContain('Keep working [hold:worker]')
    expect(saved).not.toContain('<othrys-worker')
    expect(heard().filter(row => row.kind === 'prompt' && row.sessionId === worker.sessionId)
      .every(row => row.pid === worker.pid)).toBe(true)
    const { runners: [runner] } = await health({ othrys })
    await othrys.restart({
      whileStopped: async () => {
        process.kill(
          runner!.pid,
          'SIGKILL',
        ); await gone({ pid: runner!.pid })
      },
      restored: { id: titan.id },
    })
    await titan.owner({
      args: [
        'task',
        'send',
        key,
        '--harness',
        'agent',
        '--account',
        'agent:acp',
        '--text',
        'Continue after runner loss',
      ],
    })
    const resumed = await until({
      what: 'a new ACP process to reload the worker',
      check: () => heard().find(row => row.text?.endsWith('Continue after runner loss')),
    })
    expect(resumed.pid).not.toBe(worker.pid)
    expect(resumed.sessionId).toBe(worker.sessionId)
    expect(heard().some(row => row.kind === 'load' && row.pid === resumed.pid)).toBe(true)
    expect(heard().some(row => row.text?.includes('A message while working'))).toBe(false)
  },
)

test(
  'an agent that ignores cancellation is retired before Stop returns and can be reopened',
  async () => {
    const first = await session({
      flags: [
        '--ignore-cancel',
        '--ignore-term',
      ],
    })
    first.send({ text: 'Ignore Stop [hold:ignored-stop]' })
    const before = await until({
      what: 'the resistant ACP turn to start',
      check: () => heard().find(row => row.text?.includes('Ignore Stop')),
    })
    await first.opened.interrupt({ cancelQueued: true })
    expect(first.events.some(event => typeof event === 'object' && event.type === 'ended')).toBe(true)
    const next = await session({ previous: first.opened })
    const id = next.send({ text: 'Continue after forced Stop' })
    await next.finished({ id })
    const after = heard().findLast(row => row.kind === 'prompt')!
    expect(after.pid).not.toBe(before.pid)
    expect(after.sessionId).toBe(before.sessionId)
    await gone({ pid: before.pid })
  },
)

test.each([
  { bare: false },
  { bare: true },
])(
  'an ACP Titan receives scoped memory after takeover and native session loss (no session loading: $bare)',
  async ({ bare }) => {
    const saved = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => Object.assign(
        document,
        saved,
      ),
    }))
    editSettings({
      change: ({ document }) => {
        document.global.agents = { acp: definition({ flags: bare ? ['--bare'] : [] }) }
        document.dispatch.main = 'agent:acp'
        document.dispatch.default = [
          {
            harness: 'agent',
            account: 'agent:acp',
            model: 'default',
          },
        ]
        document.global.agentsInRunner = true
      },
    })
    const ownerMemory = memoryPath({ file: 'owner.md' })
    mkdirSync(
      dirname(ownerMemory),
      { recursive: true },
    )
    writeFileSync(
      ownerMemory,
      '# Owner\n\n- A synthetic memory: blue birds.\n',
    )
    await othrys.restart()
    const titan = await othrys.titan()
    const hold = `titan-acp-${titan.id}`
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'digest-task',
        '--title',
        'A synthetic board task',
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        `Titan through ACP [hold:${hold}]`,
      ],
    })
    const first = await until({
      what: 'the ACP Titan to hear its first input',
      check: () => heard().find(row => row.text?.endsWith(`Titan through ACP [hold:${hold}]`)),
    })
    expect(first.text).toContain('<othrys-digest')
    expect(first.text).toContain('Open cards: 1 not started')
    expect(first.text).toContain(`Memory file ${ownerMemory}:\n# Owner\n\n- A synthetic memory: blue birds.`)
    expect(first.text).toContain('Conversation context:')
    await othrys.restart({ restored: { id: titan.id } })
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        hold,
      ),
      '',
    )
    await until({
      what: 'the ACP Titan to finish its held turn',
      check: () => loadTitan({ titanId: titan.id }).state.cards.$titan?.sessionActivity === 'finished',
    })
    writeFileSync(
      memoryPath({ file: 'owner.md' }),
      '# Owner\n\n- A synthetic memory: green birds.\n',
    )
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'next-digest-task',
        '--title',
        'Another synthetic board task',
      ],
    })
    const takeover = `After ACP takeover ${titan.id}`
    await titan.owner({
      args: [
        'send',
        '--text',
        takeover,
      ],
    })
    const next = await until({
      what: 'the ACP Titan to hear the next input',
      check: () => heard().find(row => row.text?.endsWith(takeover)),
    })
    expect(next.pid).toBe(first.pid)
    expect(next.sessionId).toBe(first.sessionId)
    expect(next.text).toContain('<othrys-digest')
    expect(next.text).toContain('Open cards: 2 not started')
    expect(next.text).toContain(`Memory file ${ownerMemory} changed:`)
    expect(next.text).toContain('Removed from # Owner: - A synthetic memory: blue birds.')
    expect(next.text).toContain('Added under # Owner: - A synthetic memory: green birds.')
    const page = await titan.page()
    expect(JSON.stringify(await page.send({
      name: 'agents',
      args: [],
    }))).toContain('Messages wait for the turn to finish')
    page.close()
    await until({
      what: 'the ACP Titan to finish before losing its native process',
      check: () => loadTitan({ titanId: titan.id }).state.cards.$titan?.sessionActivity === 'finished',
    })
    const { runners: [runner] } = await health({ othrys })
    await othrys.restart({
      whileStopped: async () => {
        process.kill(
          runner!.pid,
          'SIGKILL',
        )
        await gone({ pid: runner!.pid })
      },
      restored: { id: titan.id },
    })
    const afterLoss = `Use the same memory after ACP process loss ${titan.id}`
    await titan.owner({
      args: [
        'send',
        '--text',
        afterLoss,
      ],
    })
    const restored = await until({
      what: 'the ACP Titan to receive its first input after native process loss',
      check: () => heard().find(row => row.text?.endsWith(afterLoss)),
    })
    expect(restored.pid).not.toBe(first.pid)

    if (bare) {
      expect(restored.sessionId).not.toBe(first.sessionId)
      expect(restored.text).toContain(`Memory file ${ownerMemory}:\n# Owner\n\n- A synthetic memory: green birds.`)
      expect(restored.text?.split('A synthetic memory: green birds.')).toHaveLength(2)
      expect(restored.text).not.toContain('A synthetic memory: blue birds.')
    } else {
      expect(restored.sessionId).toBe(first.sessionId)
      expect(restored.text).not.toContain('A synthetic memory: green birds.')
    }

    await until({
      what: 'the ACP Titan recovered turn to finish',
      check: () => loadTitan({ titanId: titan.id }).state.cards.$titan?.sessionActivity === 'finished',
    })
    const unchanged = `Continue with unchanged ACP memory ${titan.id}`
    await titan.owner({
      args: [
        'send',
        '--text',
        unchanged,
      ],
    })
    const following = await until({
      what: 'the input following ACP recovery to arrive',
      check: () => heard().find(row => row.text?.endsWith(unchanged)),
    })
    expect(following.text).not.toContain('A synthetic memory: green birds.')
  },
)

test(
  'a plain command agent keeps the exact first prompt bytes and does not ask for Titan context',
  async () => {
    const plain: CommandAgent = {
      label: 'Plain command',
      models: ['default'],
      command: [
        process.execPath,
        '-e',
        "let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>console.log(JSON.stringify(text)))",
      ],
    }
    editSettings({
      change: ({ document }) => {
        document.global.agents.plain = plain
      },
    })
    const env = {
      ...process.env,
      OTHRYS_AGENT_HOME: join(
        process.env.OTHRYS_HOME!,
        'plain',
      ),
    }
    const provider = commandProvider()
    expect(providerAsksOthrys({
      provider,
      env,
    })).toBe(false)
    const opened = await provider.open({
      cwd: process.env.OTHRYS_HOME!,
      env,
      settings: {},
      commandAgent: plain,
      signal: new AbortController().signal,
    })
    onTestFinished(() => opened.close())
    const text = 'A plain first prompt.\nUnicode: 🦉\nTrailing newline.\n'

    const input = async function* () {
      yield {
        id: 'plain-first',
        text,
        images: [],
      }
    }

    const events: HostedEvent[] = []

    for await (const event of opened.run({ input: input() })) {
      events.push(event)
    }

    const end = events.find((event): event is {
      type: 'turn-ended'
      outcome: TurnOutcome
    } => typeof event === 'object' && event.type === 'turn-ended')!
    expect(JSON.parse(end.outcome.assistant.map(message => message.text).join(''))).toBe(text)
  },
)

test(
  'an opening ACP process follows its session abort signal',
  async () => {
    const controller = new AbortController()
    let pid: number | undefined
    let settled = false
    const opening = factory.open({
      cwd: process.env.OTHRYS_HOME!,
      env: {
        ...process.env,
        OTHRYS_AGENT_HOME: join(
          process.env.OTHRYS_HOME!,
          'startup-stop',
        ),
      },
      settings: { model: 'default' },
      commandAgent: definition({ flags: ['--hang-init'] }),
      signal: controller.signal,
      spawned({ child }) {
        pid = child.pid
      },
    })
    const result = opening.then(
      session => ({ session }),
      error => ({ error }),
    ).finally(() => {
      settled = true
    })
    onTestFinished(async () => {
      controller.abort()

      if (pid && await alive({ pid })) {
        process.kill(
          pid,
          'SIGKILL',
        )
      }

      const finished = await result

      if ('session' in finished) {
        await finished.session.close()
      }
    })
    await until({
      what: 'ACP initialization to begin',
      check: () => pid && heard().some(row => row.kind === 'initialize' && row.pid === pid),
    })
    controller.abort()
    await until({
      what: 'the opening ACP session to stop',
      check: () => settled,
    })
    expect(await result).toHaveProperty('error')
    await gone({ pid: pid! })
  },
)
