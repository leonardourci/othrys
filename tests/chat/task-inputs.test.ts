// Runs for: apps/server/chat, apps/server/messages, apps/server/tasks, apps/server/titan, apps/server/workers
// Holds: everything that reaches a worker is saved in its card's chat copy and shown in the task's chat, message lookup and Activity under the one who wrote it, with only that sender's words.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { taskInputs } from '#chat/task-inputs.ts'
import type { ThreadEntry } from '#chat/transcripts-read.ts'
import { steeringMessages } from '#messages/inbox-notice.ts'
import { STEERING_NOTICE } from '#messages/steering-text.ts'
import { enqueueSteering } from '#messages/inbox.ts'
import { readEvents } from '#store/event-log.ts'
import type { TitanEvent } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { relevantUpdate } from '#tasks/updates.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { scratchHome, taskFolder } from '../setup/task-folder.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

interface SavedLine {
  t: string
  kind: string
  sender?: string
  text: string
}

const sendAs = ({
  titan,
  task,
  actor,
  text,
}: {
  titan: Titan
  task: string
  actor?: string
  text: string
}) => titan.owner({
  args: [
    'send',
    '--task',
    task,
    '--text',
    text,
    '--about',
    'update',
    ...(actor ? [
      '--actor',
      actor,
    ] : []),
  ],
})

test(
  'each message to a worker is saved and shown under its real author, without the text Othrys wraps around it',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'authors' })
    const { id: task } = await titan.task({ key: 'authors' })
    const senders = [
      {
        text: 'Words of the owner',
        kind: 'owner',
        role: 'You',
      },
      {
        text: 'Words of Titan',
        actor: 'titan',
        kind: 'agent',
        sender: 'titan',
        role: 'Titan',
      },
      {
        text: 'Words of Othrys',
        actor: 'othrys',
        kind: 'milestone',
        sender: 'othrys',
        role: 'Othrys',
      },
      {
        text: 'Words of a finished job',
        actor: `worker:${task}`,
        kind: 'agent',
        sender: `worker:${task}`,
        role: `worker:${task}`,
      },
      {
        text: 'Words of another agent',
        actor: 'agent:hades',
        kind: 'owner',
        sender: 'hades',
        role: 'You',
      },
    ]

    for (const {
      text,
      actor,
    } of senders) {
      await sendAs({
        titan,
        task,
        actor,
        text,
      })
      await until({
        what: `the worker to receive "${text}"`,
        check: () => worker.received.some(heard => heard.includes(text)),
      })
    }

    const chatLines = () => readFileSync(
      join(
        taskFolder({
          home: scratchHome(),
          task,
        }),
        'task.log',
      ),
      'utf8',
    ).split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as SavedLine)
      .filter(line => line.t === 'chat')
    await until({
      what: 'the chat copy to hold every message',
      check: () => senders.every(({ text }) => chatLines().some(line => line.text.includes(text))),
    })
    const saved = chatLines()
    expect(saved.filter(line => line.text.includes('Words of'))
      .map(({
        kind,
        sender,
        text,
      }) => ({
        kind,
        sender,
        text,
      }))).toEqual(senders.map(({
      kind,
      sender,
      text,
    }) => ({
      kind,
      sender,
      text,
    })))
    expect(saved.filter(line => line.text.includes('Othrys inbox IDs'))).toEqual([])

    const { thread } = await titan.owner({
      args: [
        'task',
        'chat',
        task,
      ],
    })
    expect((thread.entries as ThreadEntry[]).filter(entry => entry.text.startsWith('Words of'))
      .map(({
        role,
        text,
      }) => ({
        role,
        text,
      }))).toEqual(senders.map(({
      role,
      text,
    }) => ({
      role,
      text,
    })))

    const asked = readEvents({
      titanId: titan.id,
      cardId: task,
      types: ['card.replied'],
    }).flatMap(event => relevantUpdate({ event: event as Parameters<typeof relevantUpdate>[0]['event'] }) ?? [])
      .filter(row => row.kind === 'ask')
    expect(asked.map(({
      state,
      note,
    }) => `${state}: ${note}`)).toEqual([
      'You asked: Words of the owner',
      'hades asked: Words of another agent',
    ])
  },
)

test(
  'a message another agent sent to Titan is looked up under that agent, not as the owner\'s',
  async () => {
    const titan = await othrys.titan()

    for (const {
      id,
      actor,
    } of [
        {
          id: 'from-owner',
          actor: 'cli',
        },
        {
          id: 'from-agent',
          actor: 'agent:hades',
        },
      ]) {
      await titan.owner({
        args: [
          'send',
          '--text',
          `Message ${id}`,
          '--actor',
          actor,
          '--idempotency-key',
          id,
        ],
      })
    }

    const roleOf = async ({ id }: { id: string }) => {
      const found = await titan.owner({
        args: [
          'titan',
          'message',
          '--id',
          id,
        ],
      })

      return (found.messages as {
        id: string
        role: string
      }[]).find(message => message.id === id)?.role
    }

    expect(await roleOf({ id: 'from-owner' })).toBe('owner')
    expect(await roleOf({ id: 'from-agent' })).toBe('agent:hades')
  },
)

test(
  'an input is matched to its senders when Othrys joined, repeated or added to their words',
  async () => {
    const titan = await othrys.titan()
    const { id: task } = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Input shapes',
      ],
    })).card
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        for (const {
          id,
          source,
        } of [
            {
              id: 'inbox-titan',
              source: 'titan',
            },
            {
              id: 'inbox-owner',
              source: 'web',
            },
          ]) {
          enqueueSteering({
            writer,
            ref: task,
            id,
            text: `Inbox words from ${source}`,
            source,
            meta: {
              actor: source,
              at: '2026-12-30T10:00:00.000Z',
            },
          })
        }
      },
    })
    const { state } = loadTitan({ titanId: titan.id })
    const reply = ({
      id,
      actor,
      text,
    }: {
      id: string
      actor: string
      text: string
    }) => ({
      type: 'card.replied',
      id: `${id}:queued`,
      cardId: task,
      actor,
      at: '2026-12-30T10:00:00.000Z',
      data: {
        reply: id,
        state: 'queued',
        text,
      },
    }) as unknown as TitanEvent
    const events = [
      reply({
        id: 'short',
        actor: 'titan',
        text: 'Go on',
      }),
      reply({
        id: 'long',
        actor: 'web',
        text: 'Go on\n\nand keep the old file',
      }),
    ]
    const wrapped = steeringMessages({
      task,
      titanId: titan.id,
      messages: state.cards[task]!.steering!,
    })
    const read = ({
      text,
      startedOutside = false,
      inputUuid,
    }: {
      text: string
      startedOutside?: boolean
      inputUuid?: string
    }) => taskInputs({
      card: {
        ...state.cards[task]!,
        agent: {
          provider: 'claude',
          sessionId: 'shapes',
          ...(startedOutside ? {} : { host: 'othrys' as const }),
        },
      },
      events,
      state,
    })({
      entry: {
        id: '0:m0',
        kind: 'message',
        role: 'user',
        text,
        at: '2026-12-30T11:00:00.000Z',
        inputUuid,
      },
    }).map(({
      kind,
      sender,
      text,
    }) => [
      kind,
      sender,
      text,
    ])
    const fromTitan = [
      'agent',
      'titan',
      'Go on',
    ]
    const fromOwner = [
      'owner',
      undefined,
      'Go on\n\nand keep the old file',
    ]
    const inbox = [
      [
        'agent',
        'titan',
        'Inbox words from titan',
      ],
      [
        'owner',
        undefined,
        'Inbox words from web',
      ],
    ]

    expect(read({ text: 'Go on\n\nOthrys: Resumed after a pause.' })).toEqual([fromTitan])
    expect(read({ text: 'Go on\n\nand keep the old file' })).toEqual([fromOwner])
    expect(read({
      text: 'Words the harness changed',
      inputUuid: 'long',
    })).toEqual([fromOwner])
    expect(read({ text: wrapped })).toEqual(inbox)
    expect(read({ text: `Go on\n\n${wrapped}` })).toEqual([
      fromTitan,
      ...inbox,
    ])
    expect(read({ text: `${STEERING_NOTICE}["inbox-titan"]. Read the full instructions.` })).toEqual([inbox[0]])
    expect(read({ text: 'Othrys restarted during your turn.' })).toEqual([
      [
        'milestone',
        'othrys',
        'Othrys restarted during your turn.',
      ],
    ])
    expect(read({
      text: 'Typed in the terminal',
      startedOutside: true,
    })).toEqual([
      [
        'owner',
        undefined,
        'Typed in the terminal',
      ],
    ])
  },
)
