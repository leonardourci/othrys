import { beforeAll, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { TITAN_CARD } from '#titan/identity.ts'
import { sendChatMessage } from '#web-titan/chat-send.ts'
import { connectPage } from './setup/connection-page.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

const pageLog = vi.hoisted(() => vi.fn())

vi.mock(
  '#web-app/log.ts',
  () => ({
    log: pageLog,
    setLogMode: () => {},
    startPageLog: () => () => {},
    takeFrames: () => ({}),
  }),
)

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const sendLines = ({ messageId }: { messageId: string }) => pageLog.mock.calls
  .map(([line]) => line)
  .filter(line => line.messageId === messageId)

test(
  'the page logs how long each send stayed grey and waited for its turn',
  async () => {
    const primary = await othrys.titan()
    const {
      client,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const command = client.commandFor({ id: primary.id })

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      const local = randomUUID()
      await sendChatMessage({
        command,
        card: TITAN_CARD,
        text: 'private owner words',
        id: local,
      })
      await until({
        what: 'both timings of the send',
        check: () => sendLines({ messageId: local }).length === 2,
      })
      const logged = sendLines({ messageId: local })

      expect(logged.map(line => line.operation).toSorted()).toEqual([
        'page.send-ack',
        'page.send-turn',
      ])

      for (const line of logged) {
        expect(line).toMatchObject({
          titanId: primary.id,
          ms: expect.any(Number),
          connection: 'local',
          visibility: 'visible',
        })
      }

      expect(JSON.stringify(logged)).not.toContain('private owner words')

      vi.stubGlobal(
        'location',
        new URL(`https://owner.example.ts.net/titan/${primary.id}/`),
      )
      Object.assign(
        document,
        { visibilityState: 'hidden' },
      )
      const remote = randomUUID()
      await sendChatMessage({
        command,
        card: TITAN_CARD,
        text: 'sent from far away',
        id: remote,
      })

      expect(sendLines({ messageId: remote })).toContainEqual(expect.objectContaining({
        operation: 'page.send-ack',
        connection: 'remote',
        visibility: 'hidden',
      }))
    } finally {
      close()
    }
  },
)

test(
  'a task send stays grey until the task chat shows it',
  async () => {
    const primary = await othrys.titan()
    await primary.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'timed',
        '--title',
        'Timed send',
      ],
    })
    const task = await primary.task({ key: 'timed' })
    const {
      client,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const command = client.commandFor({ id: primary.id })

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      await command({
        name: 'page',
        args: [
          '--card',
          task.id,
        ],
      })
      await command({
        name: 'thread',
        args: [task.id],
      })
      const id = randomUUID()
      await sendChatMessage({
        command,
        card: task.id,
        text: 'start on this',
        id,
      })
      await until({
        what: 'the grey time once the chat has the message',
        check: () => sendLines({ messageId: id }).some(line => line.operation === 'page.send-ack'),
      })

      expect(sendLines({ messageId: id })).toContainEqual(expect.objectContaining({
        operation: 'page.send-ack',
        taskId: task.id,
      }))
    } finally {
      close()
    }
  },
)
