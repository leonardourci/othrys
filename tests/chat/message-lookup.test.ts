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
