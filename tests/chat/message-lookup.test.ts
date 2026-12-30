// Runs for: apps/server/chat, apps/server/messages, apps/server/titan
// Holds: looking up by id a message the owner sent to Titan from the command line, with no task.
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a message sent to Titan from the command line without a task is found again by its id',
  async () => {
    const titan = await othrys.titan()
    const sent = await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'check the invoices tonight',
      ],
    })

    const found = await titan.owner({
      args: [
        'titan',
        'message',
        '--id',
        sent.message,
      ],
    })

    expect(found.messages.map((message: { id: string }) => message.id)).toContain(sent.message)
  },
)

test(
  'sending the same command-line message to Titan again with its event id is a retry, not a conflict',
  async () => {
    const titan = await othrys.titan()
    const args = [
      'titan',
      'send',
      '--text',
      'retry the nightly export',
      '--event-id',
      'message-lookup-retry',
    ]
    const first = await titan.owner({ args })
    const second = await titan.owner({ args })

    expect(second.message).toBe(first.message)
    expect(second.duplicate).toBe('event id already applied; nothing appended')
  },
)
