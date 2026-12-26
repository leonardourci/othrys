// Runs for: apps/server/diagnostics, apps/web/src/app, apps/web/src/connection, apps/web/src/poleis/polis-bar.tsx, apps/web/src/poleis/polis-last-titan.ts, apps/web/src/poleis/polis-looks.tsx, apps/web/src/titan
// Holds: the grey bubble and waiting badge times the page logs for each send, through the real connection store; `observability.test.ts` checks how `debug performance` reports them.
import { beforeAll, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { TITAN_CARD } from '#titan/identity.ts'
import { sendChatMessage } from '#web-chat/chat-send.ts'
import { connectPage } from '../setup/connection-page.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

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
      const remote = randomUUID()
      await sendChatMessage({
        command: ({
          name,
          ...request
        }) => {
          const sending = command({
            name,
            ...request,
          })
          Object.assign(
            document,
            { visibilityState: 'hidden' },
          )
          document.dispatchEvent(new Event('visibilitychange'))
          Object.assign(
            document,
            { visibilityState: 'visible' },
          )
          document.dispatchEvent(new Event('visibilitychange'))

          return sending
        },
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
  'a task send stays grey until its chat shows it, and a chat closed first logs no grey time',
  async () => {
    const primary = await othrys.titan()

    for (const key of [
      'shown',
      'closed',
    ]) {
      await primary.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          key,
        ],
      })
    }

    const shown = await primary.task({ key: 'shown' })
    const closed = await primary.task({ key: 'closed' })
    const {
      client,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const command = client.commandFor({ id: primary.id })
    const openChats = ({ cards }: { cards: string[] }) => command({
      name: 'page',
      args: cards.flatMap(card => [
        '--card',
        card,
      ]),
    })

    const loadChat = async ({ card }: { card: string }) => {
      await command({
        name: 'thread',
        args: [card],
      })
      await until({
        what: 'the task chat to load',
        check: () => !!client.snapshot().taskThreads[card],
      })
    }

    const greyTimes = ({ messageId }: { messageId: string }) => sendLines({ messageId })
      .filter(line => line.operation === 'page.send-ack')

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      await openChats({
        cards: [
          shown.id,
          closed.id,
        ],
      })
      const kept = randomUUID()
      const dropped = randomUUID()
      await sendChatMessage({
        command,
        card: shown.id,
        text: 'start on this',
        id: kept,
      })
      await sendChatMessage({
        command,
        card: closed.id,
        text: 'and on this',
        id: dropped,
      })

      expect(greyTimes({ messageId: kept })).toEqual([])

      await openChats({ cards: [shown.id] })
      await openChats({
        cards: [
          shown.id,
          closed.id,
        ],
      })
      await loadChat({ card: closed.id })
      await loadChat({ card: shown.id })
      await until({
        what: 'the grey time once the chat has the message',
        check: () => greyTimes({ messageId: kept }).length > 0,
      })

      expect(greyTimes({ messageId: kept }))
        .toEqual([expect.objectContaining({ taskId: shown.id })])
      expect(greyTimes({ messageId: dropped })).toEqual([])
    } finally {
      close()
    }
  },
)
