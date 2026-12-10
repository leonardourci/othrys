import { expect, test } from 'vitest'
import { emptyTitan } from '#core/reducer.ts'
import type { TitanState } from '#core/model.ts'
import { titanMessages } from '#titan/chat-messages.ts'
import { titanConfig } from '#titan/config.ts'
import { MESSAGE_WINDOW, messageIndex, windowMessages } from '#titan/message-index.ts'
import type { TitanMessage } from '#titan/model.ts'
import type { ThreadEntry } from '#titan/transcripts-read.ts'

const titan = titanConfig({ state: emptyTitan() }).titan.id
const at = ({ minute }: { minute: number }) => new Date(Date.UTC(
  2026,
  0,
  1,
  0,
  minute,
)).toISOString()

const sent = ({
  minute,
  text = `message ${minute}`,
}: {
  minute: number
  text?: string
}): TitanMessage => ({
  id: `message-${minute}`,
  action: 'send',
  text,
  at: at({ minute }),
  actor: 'web',
  titan,
})

const holding = ({ messages }: { messages: TitanMessage[] }): TitanState => ({
  ...emptyTitan(),
  titanMessages: messages,
})

// What a restart would build: the same messages as new objects, with nothing worked out for them yet.
const rebuilt = ({ messages }: { messages: TitanMessage[] }) =>
  messageIndex({ state: holding({ messages: structuredClone(messages) }) })

test(
  'the message index kept through changes equals one built afresh, after each kind of change and a burst',
  () => {
    let messages = Array.from(
      { length: 40 },
      (
        _,
        minute,
      ) => sent({ minute }),
    )
    const edit = ({
      id,
      change,
    }: {
      id: string
      change: Partial<TitanMessage>
    }) => messages.map(message => message.id === id ? {
      ...message,
      ...change,
    } : message)
    const changes: Record<string, () => TitanMessage[]> = {
      send: () => [
        ...messages,
        sent({ minute: 40 }),
      ],
      'same time': () => [
        ...messages,
        {
          ...sent({ minute: 40 }),
          id: 'message-40-twin',
        },
      ],
      backdated: () => [
        ...messages,
        {
          ...sent({ minute: 2 }),
          id: 'message-late',
        },
      ],
      failed: () => edit({
        id: 'message-40',
        change: { failure: 'not taken' },
      }),
      retry: () => edit({
        id: 'message-40',
        change: {
          failure: undefined,
          attempt: 2,
        },
      }),
      received: () => edit({
        id: 'message-40',
        change: { received: at({ minute: 41 }) },
      }),
      stopped: () => edit({
        id: 'message-39',
        change: { stopped: true },
      }),
      resend: () => [
        ...messages,
        {
          ...sent({
            minute: 42,
            text: 'message 39',
          }),
        },
      ],
      'new context': () => edit({
        id: 'message-5',
        change: { context: 'about the export' },
      }),
      'replaced divider': () => edit({
        id: 'message-6',
        change: {
          kind: 'divider',
          text: 'Compacted',
        },
      }),
      'another Titan': () => [
        ...messages,
        {
          ...sent({ minute: 43 }),
          titan: 'someone-else',
        },
      ],
      removed: () => messages.filter(message => message.id !== 'message-7'),
      burst: () => [
        ...messages,
        ...Array.from(
          { length: 200 },
          (
            _,
            index,
          ) => sent({ minute: 100 + index }),
        ),
      ],
    }

    messageIndex({ state: holding({ messages }) })

    for (const [
      name,
      change,
    ] of Object.entries(changes)) {
      messages = change()
      expect(
        messageIndex({ state: holding({ messages }) }),
        name,
      ).toEqual(rebuilt({ messages }))
    }
  },
)

test(
  'a page built from the newest messages gives the lines of older sends the same receipts as one built from all of them',
  () => {
  // Sixty sends of the same words, one with an id the transcript records, then more than a window of other messages.
    const messages = [
      ...Array.from(
        { length: 60 },
        (
          _,
          minute,
        ) => sent({
          minute,
          text: 'ok',
        }),
      ),
      ...Array.from(
        { length: MESSAGE_WINDOW * 2 },
        (
          _,
          index,
        ) => sent({ minute: 100 + index }),
      ),
    ]
    const line = ({
      id,
      minute,
      text,
      inputUuid,
    }: {
      id: string
      minute: number
      text: string
      inputUuid?: string
    }): ThreadEntry => ({
      id,
      role: 'user',
      kind: 'message',
      text,
      at: at({ minute }),
      inputUuid,
    })
    // Both reach the transcript long after they were sent.
    const transcript = [
      line({
        id: 'late-by-id',
        minute: 200,
        text: 'message 100',
        inputUuid: 'message-100',
      }),
      line({
        id: 'late-by-words',
        minute: 201,
        text: 'ok',
      }),
    ]
    const index = messageIndex({ state: holding({ messages }) })
    const rows = ({ saved }: { saved: TitanMessage[] }) => titanMessages({
      messages: saved,
      transcript,
      boundaries: true,
    }).filter(row => transcript.some(entry => entry.id === row.id))
    const paged = rows({
      saved: windowMessages({
        index,
        start: index.sorted.length - MESSAGE_WINDOW,
        end: index.sorted.length,
        transcript,
      }),
    })

    expect(paged).toEqual(rows({ saved: index.sorted }))
    expect(paged.map(row => [
      row.reference,
      row.receipt,
    ])).toEqual([
      [
        'message-100',
        'delivered',
      ],
      [
        'message-59',
        'delivered',
      ],
    ])
  },
)
