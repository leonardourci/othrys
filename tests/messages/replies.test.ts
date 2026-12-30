// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/messages, apps/server/titan, apps/server/workers
import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { followUpSteering } from '#messages/inbox-follow-up.ts'
import { enqueueSteering } from '#messages/inbox.ts'
import { agentCli, startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'plain messages retain delivery and read receipts, and workers report replies without request IDs',
  async () => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Run the work.' })
    const { worker } = await titan.startTask({ key: 'plain-replies' })
    const { id: task } = await titan.task({ key: 'plain-replies' })
    const send = () => agentCli({
      titan,
      session: main,
      args: [
        'send',
        '--task',
        task,
        '--text',
        'Which port does it use?',
        '--about',
        'update',
        '--idempotency-key',
        'port-instruction',
      ],
    })

    const refused = await agentCli({
      titan,
      session: main,
      args: [
        'send',
        '--task',
        task,
        '--text',
        'Which port does it use?',
        '--about',
        'update',
        '--needs-reply',
      ],
    })
    expect(refused.status).not.toBe(0)
    expect(refused.output.code).toBe('VALIDATION_ERROR')

    const sent = await send()
    expect(sent.status).toBe(0)
    expect(sent.output.reply).toMatchObject({
      state: 'delivered',
      sent: true,
    })
    await send()
    await until({
      what: 'the plain instruction to be read',
      check: async () => {
        const shown = await titan.owner({
          args: [
            'task',
            'show',
            task,
            '--full',
          ],
        })

        return shown.task.steering?.find((message: {
          id: string
          ack?: unknown
        }) =>
          message.id === 'port-instruction')?.ack
      },
    })
    expect(worker.received.filter(text => text.includes('Which port does it use?'))).toHaveLength(1)
    expect(worker.received.some(text => text.includes('reply: port-instruction'))).toBe(false)

    await workerLine({
      titan,
      key: task,
      line: 'reply: 8080',
    })
    await until({
      what: 'Titan to receive the plain reply update',
      check: () => main.received.some(text => text.includes('8080')),
    })
    await othrys.restart({})
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task,
        '--full',
      ],
    })
    expect(shown.task.steering).toContainEqual(expect.objectContaining({
      id: 'port-instruction',
      text: 'Which port does it use?',
      ack: expect.objectContaining({ outcome: 'read' }),
    }))
    const updates = await titan.owner({
      args: [
        'task',
        'updates',
        task,
      ],
    })
    expect(updates.events).toContainEqual(expect.objectContaining({
      type: 'task.worker-line',
      data: expect.objectContaining({
        code: 'reply',
        text: '8080',
      }),
    }))
  },
)

test(
  'an instruction nobody reads is announced again after 90 seconds, three times at most',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Nobody reads this',
        '--key',
        'unread',
      ],
    })
    const { id: task } = await titan.task({ key: 'unread' })
    const { createdAt } = loadTitan({ titanId: titan.id }).state.cards[task]!
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => enqueueSteering({
        writer,
        ref: task,
        id: 'unread-instruction',
        text: 'Use port 8080.',
        source: 'titan',
        meta: {
          at: createdAt!,
          actor: 'titan',
        },
      }),
    })
    const announced: string[] = []

    const announcedAfter = async ({ seconds }: { seconds: number }) => {
      await followUpSteering({
        titanId: titan.id,
        now: Date.parse(createdAt!) + seconds * 1000,
        notify: ({ message }) => {
          announced.push(message)

          return Promise.resolve({ result: 'delivered' })
        },
      })

      return announced.length
    }

    expect(await announcedAfter({ seconds: 89 })).toBe(0)
    expect(await announcedAfter({ seconds: 90 })).toBe(1)
    expect(await announcedAfter({ seconds: 179 })).toBe(1)
    expect(await announcedAfter({ seconds: 180 })).toBe(2)
    expect(await announcedAfter({ seconds: 270 })).toBe(3)
    expect(await announcedAfter({ seconds: 360 })).toBe(3)
    expect(new Set(announced)).toEqual(new Set(['unread-instruction']))
  },
)
