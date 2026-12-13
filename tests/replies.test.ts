import { beforeAll, expect, test } from 'vitest'
import { agentCli, startOthrys, until, type Othrys } from './setup/othrys.ts'
import { workerLine } from './setup/worker-log.ts'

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
