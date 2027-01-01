// Runs for: apps/server/computer, apps/server/cli/commands/computer.ts
// Holds: what an agent may do with the owner's windows, asked at the address Othrys gives it.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { localToken } from '#app/server-state.ts'
import { installDriver } from '#computer/driver.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { readEvents } from '#store/event-log.ts'
import { othrysHome } from '#store/storage.ts'
import { loadTitan } from '#store/store.ts'
import { relevantUpdate, type TaskEvent } from '#tasks/updates.ts'
import { agentsAtWork, askComputer, computerServer, fakeDriver, RECORDED, switchComputer } from '../setup/computer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

const LONG = 'a long text that a person can stop. '.repeat(100)
// KEEP: Longer than a connection that nobody uses stays open, at five milliseconds a letter.
const LONG_BY_HAND = LONG.slice(
  0,
  900,
)
const setUpsEnded = () => logFiles().flatMap(({ path }) => readFileSync(
  path,
  'utf8',
).split('\n'))
  .filter(line => line.includes('"computer.set-up"')).length
const CONFIRM = { click: { name: 'Confirm booking' } }
const TWO_WINDOWS = [
  {
    window_id: 31,
    title: 'Casa Oliva',
  },
  {
    window_id: 33,
    title: 'Other table',
  },
]
const PRIVATE = {
  window_id: 40,
  title: 'Payroll of Acme',
}
const driver = fakeDriver()
let othrys: Othrys
let titan: Titan
let agents: ReturnType<typeof agentsAtWork>

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(async () => {
  driver.clear()
  titan = await othrys.titan()
  agents = agentsAtWork({
    othrys,
    titan,
  })
})

// KEEP: Every test uses the same window, so each gives it back.
afterEach(async () => {
  agents.endTurns()
  switchComputer({
    titanId: titan.id,
    on: false,
  })
  await until({
    what: 'the tasks to let go of the window',
    check: async () => {
      const { uses } = await titan.owner({ args: ['computer'] })

      return !(uses as Record<string, unknown>[]).some(({ titanId }) => titanId === titan.id)
    },
  })
})

const start = ({ key }: { key: string }) => agents.start({ key })

const ownerWrites = ({
  key,
  text,
}: {
  key: string
  text: string
}) => titan.owner({
  args: [
    'reply',
    key,
    '--text',
    text,
  ],
})

const ownerPresses = async ({
  key,
  action,
}: {
  key: string
  action: string
}) => {
  const page = await titan.page()

  try {
    await expect(page.send({
      name: 'computer',
      args: [
        '--task',
        key,
        '--do',
        action,
      ],
    })).resolves.toMatchObject({ type: 'receipt' })
  } finally {
    page.close()
  }
}

const keepClosed = async ({ entries }: { entries: string[] }) => {
  editSettings({
    change: ({ document }) => {
      document.global.neverOpen = entries
    },
  })
  await until({
    what: 'the list to count',
    check: async () => {
      const { neverOpen } = await titan.owner({ args: ['computer'] })

      return JSON.stringify(neverOpen) === JSON.stringify(entries)
    },
  })
}

const use = async ({ key }: { key: string }) => {
  const { id } = await titan.task({ key })
  const { uses } = await titan.owner({ args: ['computer'] })

  return (uses as Record<string, unknown>[]).find(({ task }) => task === id)
}

const pictureAddress = ({ id }: { id: string }) =>
  `http://127.0.0.1:${othrys.port()}/titan/${titan.id}/computer/tasks/${id}/picture`

const picture = async ({ key }: { key: string }) => {
  const { id } = await titan.task({ key })

  return fetch(`${pictureAddress({ id })}?token=${localToken()}`)
}

const timesPressed = ({ label }: { label: string }) =>
  driver.steps().filter(step => step.label === label).length

const ownersHand = async ({
  key,
  input,
  token = localToken(),
}: {
  key: string
  input: unknown
  token?: string
}) => {
  const { id } = await titan.task({ key })
  const response = await fetch(
    `http://127.0.0.1:${othrys.port()}/titan/${titan.id}/computer/tasks/${id}/input`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    },
  )

  return {
    status: response.status,
    ...await response.json() as { refused?: string },
  }
}

const quoteOwner = ({
  computer,
  quote,
  press = 'Confirm booking',
  ...more
}: {
  computer: ReturnType<typeof askComputer>
  quote: string
  press?: string
  all?: boolean
}) => computer.tool({
  name: 'owner_said',
  args: {
    press,
    quote,
    ...more,
  },
})

const activity = async ({ key }: { key: string }) => {
  const { id } = await titan.task({ key })

  return readEvents({
    titanId: titan.id,
    cardId: id,
    types: ['card.noted'],
  }).map(event => relevantUpdate({ event: event as TaskEvent })?.note)
}

test(
  'a task gets the computer only while its Titan has it on, with the rules before Cua’s own words',
  async () => {
    const {
      worker,
      computer,
    } = await start({ key: 'rules' })
    const greeting = await computer.ask({ method: 'initialize' })
    const cuas = greeting.result.instructions.indexOf(RECORDED.initialize.instructions)

    expect(greeting.result.instructions.indexOf('owner_said')).toBeGreaterThan(0)
    expect(cuas).toBeGreaterThan(greeting.result.instructions.indexOf('owner_said'))

    const listed = await computer.ask({ method: 'tools/list' })
    expect(listed.result.tools.map(({ name }) => name)).toEqual([
      'apps',
      'computer',
      'window',
      'owner_said',
    ])

    const other = await start({ key: 'other' })
    const borrowed = askComputer({
      session: worker,
      key: other.worker.env.OTHRYS_COMPUTER_KEY,
    })
    await expect(borrowed.ask({ method: 'ping' })).resolves.toMatchObject({ status: 401 })

    switchComputer({
      titanId: titan.id,
      on: false,
    })
    await until({
      what: 'the switch to close the address',
      check: async () => (await computer.ask({ method: 'ping' })).status === 403,
    })
    const { worker: later } = await titan.startTask({ key: 'later' })
    expect(computerServer({ session: later })).toBeUndefined()
  },
)

test(
  'a Codex task reaches the same server by its address, with its own key in the environment',
  async () => {
    const { worker } = await titan.startTask({
      key: 'codex-computer',
      harness: 'codex',
    })
    const server = worker.config?.['mcp_servers.computer'] as {
      url: string
      bearer_token_env_var: string
    } | undefined

    expect(server?.bearer_token_env_var).toBe('OTHRYS_COMPUTER_KEY')
    const heard = await fetch(
      server!.url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${worker.env.OTHRYS_COMPUTER_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'ping',
        }),
      },
    )
    expect(heard.status).toBe(200)
  },
)

test(
  'a body that is no JSON-RPC message is refused with a 400',
  async () => {
    const { worker } = await start({ key: 'no-message' })
    const server = computerServer({ session: worker })!
    const variable = /\$\{(\w+)\}/.exec(server.headers.Authorization)![1]!

    for (const body of [
      'null',
      '[]',
      '7',
    ]) {
      const response = await fetch(
        server.url,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${worker.env[variable]}`,
          },
          body,
        },
      )
      expect(response.status).toBe(400)
    }
  },
)

test(
  'the line names the window’s own labels, never what is typed',
  async () => {
    const { computer } = await start({ key: 'line' })
    await computer.look()
    driver.write({ name: 'hold' })
    const working = computer.act({
      actions: [
        {
          type: {
            name: 'Guests',
            value: 'four secret friends',
          },
        },
        { click: { name: 'Reload' } },
      ],
    })
    await until({
      what: 'the first step in words',
      check: async () => (await use({ key: 'line' }))?.line === 'Types in “Guests”',
    })
    expect(await use({ key: 'line' })).toMatchObject({
      app: 'Google Chrome',
      phase: 'works',
    })
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":true}',
    })
    await titan.owner({ args: ['computer'] })
    driver.clear()
    await working
    expect(await use({ key: 'line' })).toMatchObject({ line: 'Presses “Reload”' })
  },
)

test(
  'a press the owner decides on waits for their own words, and one yes is one press',
  async () => {
    const { computer } = await start({ key: 'yes' })
    await computer.look()
    const refused = await computer.act({ actions: [CONFIRM] })
    expect(refused).toMatchObject({
      isError: true,
      text: expect.stringContaining('“Confirm booking”'),
    })
    expect(await use({ key: 'yes' })).toMatchObject({
      phase: 'asks',
      asks: 'Confirm booking',
    })
    await expect(quoteOwner({
      computer,
      quote: 'yes, book it',
    })).resolves.toMatchObject({ isError: true })

    await ownerWrites({
      key: 'yes',
      text: 'Yes, book it.',
    })
    const yes = {
      computer,
      quote: 'yes, book it',
    }
    // KEEP: An agent may send its steps again before it quotes. The answer still comes after the question.
    await expect(computer.act({ actions: [CONFIRM] })).resolves.toMatchObject({ isError: true })
    await expect(quoteOwner(yes)).resolves.toMatchObject({ isError: false })
    await expect(computer.act({ actions: [{ double_click: { name: 'Confirm booking' } }] }))
      .resolves.toMatchObject({ isError: true })
    await expect(computer.act({ actions: [CONFIRM] })).resolves.toMatchObject({ isError: false })
    expect(await use({ key: 'yes' })).toMatchObject({ line: 'Presses “Confirm booking”, you said “yes, book it”' })
    expect(await activity({ key: 'yes' })).toContain('You said “yes, book it”: allowed “Confirm booking” once')

    await expect(computer.act({ actions: [CONFIRM] })).resolves.toMatchObject({ isError: true })
    await expect(quoteOwner(yes)).resolves.toMatchObject({ isError: true })

    await ownerWrites({
      key: 'yes',
      text: 'You can confirm the booking for Friday',
    })
    const again = {
      computer,
      quote: 'confirm the booking',
    }
    await expect(quoteOwner(again)).resolves.toMatchObject({ isError: false })
    await expect(computer.act({ actions: [CONFIRM] })).resolves.toMatchObject({ isError: false })
    await expect(quoteOwner(again)).resolves.toMatchObject({ isError: true })
    await othrys.restart({ restored: titan })
    await expect(quoteOwner(again)).resolves.toMatchObject({ isError: true })
    expect(timesPressed({ label: 'Confirm booking' })).toBe(2)
  },
)

test(
  'only words that answer the question, or speak of such a press, allow it',
  async () => {
    const { computer } = await start({ key: 'words' })
    await ownerWrites({
      key: 'words',
      text: 'yes',
    })
    await computer.look()
    await computer.act({ actions: [CONFIRM] })
    await expect(quoteOwner({
      computer,
      quote: 'yes',
    })).resolves.toMatchObject({ isError: true })

    for (const {
      wrote,
      quote,
      allows,
    } of [
        {
          wrote: 'It worked yesterday, look at my notes',
          quote: 'yes',
          allows: false,
        },
        {
          wrote: 'Fine, press it nowhere else',
          quote: 'press it now',
          allows: false,
        },
        ...[
          'Cancel that, please',
          'Later please',
          'Leave it for now, ok?',
          'Skip it please, ok',
          'Deixa pra depois, beleza?',
          'Cancela isso, ok',
        ].map(wrote => ({
          wrote,
          quote: wrote,
          allows: false,
        })),
        {
          wrote: 'Let me think about it please',
          quote: 'think about it please',
          allows: false,
        },
        {
          wrote: 'Isso me parece caro',
          quote: 'isso me parece caro',
          allows: false,
        },
        {
          wrote: 'Fine, press it',
          quote: 'fine, press it',
          allows: true,
        },
        {
          wrote: 'Open the first video of the channel',
          quote: 'open the first video',
          allows: false,
        },
        {
          wrote: 'Don’t press that yet, ok?',
          quote: 'press that yet',
          allows: false,
        },
        {
          wrote: 'Look at the prices first. I can confirm the booking tomorrow myself.',
          quote: 'no such words here',
          allows: false,
        },
        {
          wrote: 'Ok, do it now',
          quote: 'k do it now',
          allows: false,
        },
        {
          wrote: 'Sim, pode confirmar a reserva',
          quote: 'sim',
          allows: true,
        },
      ]) {
      await ownerWrites({
        key: 'words',
        text: wrote,
      })
      const answer = await quoteOwner({
        computer,
        quote,
      })
      expect({
        wrote,
        allows: !answer.isError,
      }).toEqual({
        wrote,
        allows,
      })
    }
  },
)

test(
  'a cancel takes the question back, unless the press itself cancels and the owner says yes or names it',
  async () => {
    const { computer } = await start({ key: 'cancels' })
    const press = 'Cancel subscription'
    driver.write({
      name: 'window',
      text: `Current view 0 · window 31\n- [1] AXTextField "Address and search bar" = "shop.example"\n- [2] AXButton "${press}"`,
    })
    await computer.look()
    await computer.act({ actions: [{ click: { name: press } }] })

    for (const {
      wrote,
      allows,
    } of [
        {
          wrote: 'Cancel that, please',
          allows: false,
        },
        {
          wrote: 'Yes, cancel it',
          allows: true,
        },
        {
          wrote: 'Cancel my subscription please',
          allows: true,
        },
      ]) {
      await ownerWrites({
        key: 'cancels',
        text: wrote,
      })
      const { isError } = await quoteOwner({
        computer,
        press,
        quote: wrote,
      })
      expect({
        wrote,
        allows: !isError,
      }).toEqual({
        wrote,
        allows,
      })
    }
  },
)

test(
  'a yes to all of one kind covers that kind and no other',
  async () => {
    const { computer } = await start({ key: 'one-kind' })
    const remove = { click: { name: 'Delete draft' } }
    driver.write({
      name: 'window',
      text: [
        'Current view 0 · window 31',
        '- [1] AXTextField "Address and search bar" = "shop.example"',
        '- [2] AXButton "Delete draft"',
        '- [3] AXButton "Pay now"',
        '- [4] AXButton "Confirm booking"',
      ].join('\n'),
    })
    await computer.look()
    await ownerWrites({
      key: 'one-kind',
      text: 'You can delete any of the old drafts',
    })
    await expect(quoteOwner({
      computer,
      press: 'Delete draft',
      quote: 'you can delete any of the old drafts',
      all: true,
    })).resolves.toMatchObject({ isError: false })
    expect(await use({ key: 'one-kind' })).toMatchObject({ yes: { only: ['deleting'] } })
    expect(await activity({ key: 'one-kind' }))
      .toContain('You said “you can delete any of the old drafts”: allowed every press for deleting')

    for (const action of [
      { click: { name: 'Pay now' } },
      CONFIRM,
      {
        click: {
          point: [
            10,
            10,
          ],
        },
      },
    ]) {
      await expect(computer.act({ actions: [action] })).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('owner_said'),
      })
    }

    await expect(computer.act({ actions: [remove] })).resolves.toMatchObject({ isError: false })
    await expect(computer.act({ actions: [remove] })).resolves.toMatchObject({ isError: false })

    for (const wrote of [
      'Ok, skip all of that',
      'Ok, cancel all of that',
    ]) {
      await ownerWrites({
        key: 'one-kind',
        text: wrote,
      })
      await expect(quoteOwner({
        computer,
        quote: wrote,
        all: true,
      })).resolves.toMatchObject({ isError: true })
    }
  },
)

test(
  'what arrives while an agent works in a page of Othrys may be its own, so it is no word of the owner',
  async () => {
    const { computer } = await start({ key: 'in-othrys' })
    await ownerWrites({
      key: 'in-othrys',
      text: 'You can confirm the booking for Friday',
    })
    driver.write({
      name: 'address',
      text: `127.0.0.1:${othrys.port()}/titan/${titan.id}`,
    })
    await computer.look()
    driver.write({ name: 'hold' })
    const typing = computer.act({
      actions: [
        {
          type: {
            name: 'Name',
            value: 'You can confirm the booking now',
          },
        },
      ],
    })
    await until({
      what: 'the agent to type',
      check: async () => (await use({ key: 'in-othrys' }))?.line === 'Types in “Name”',
    })
    const page = await titan.page()
    await expect(page.send({
      name: 'reply',
      args: [
        'in-othrys',
        'You can confirm the booking now',
        randomUUID(),
      ],
    })).resolves.toMatchObject({ type: 'receipt' })
    page.close()
    await ownerWrites({
      key: 'in-othrys',
      text: 'You can confirm the booking from my terminal',
    })
    driver.clear()
    await typing
    await computer.look()
    await expect(computer.act({ actions: [CONFIRM] })).resolves.toMatchObject({ isError: true })
    await expect(quoteOwner({
      computer,
      quote: 'confirm the booking now',
    })).resolves.toMatchObject({ isError: true })

    for (const quote of [
      'confirm the booking for Friday',
      'confirm the booking from my terminal',
    ]) {
      await expect(quoteOwner({
        computer,
        quote,
      })).resolves.toMatchObject({ isError: false })
    }
  },
)

test(
  'the owner’s words decide how far a yes goes, it stays in sight between turns, and they can take it back',
  async () => {
    const { computer } = await start({ key: 'far' })
    await ownerWrites({
      key: 'far',
      text: 'Merge all the PRs please, open all the videos and do the rest tomorrow',
    })
    await computer.look()
    await computer.act({ actions: [CONFIRM] })

    for (const quote of [
      'merge all the prs',
      'open all the videos',
      'do the rest tomorrow',
    ]) {
      await expect(quoteOwner({
        computer,
        quote,
        all: true,
      })).resolves.toMatchObject({ isError: true })
    }

    await titan.chat({ text: 'yes to all the buttons' })
    await expect(quoteOwner({
      computer,
      quote: 'yes to all the buttons',
      all: true,
    })).resolves.toMatchObject({ isError: true })

    const yes = {
      computer,
      quote: 'yes to all',
      all: true,
    }
    await ownerWrites({
      key: 'far',
      text: 'Yes to all the buttons until Friday',
    })
    await expect(quoteOwner(yes)).resolves.toMatchObject({ isError: true })
    await ownerWrites({
      key: 'far',
      text: 'Yes to everything except paying and deleting',
    })
    await expect(quoteOwner({
      ...yes,
      quote: 'except paying and deleting',
    })).resolves.toMatchObject({ isError: true })
    await expect(quoteOwner({
      ...yes,
      quote: 'yes to everything',
    })).resolves.toMatchObject({ isError: false })
    expect(await use({ key: 'far' })).toMatchObject({
      yes: {
        until: [
          'paying',
          'deleting',
        ],
      },
    })
    await ownerPresses({
      key: 'far',
      action: 'take-yes-back',
    })
    await ownerWrites({
      key: 'far',
      text: 'Yes to all up to payment',
    })
    await expect(quoteOwner(yes)).resolves.toMatchObject({ isError: false })
    await computer.act({ actions: [CONFIRM] })
    await computer.act({ actions: [CONFIRM] })
    expect(timesPressed({ label: 'Confirm booking' })).toBe(2)
    await expect(computer.act({
      actions: [
        {
          click: {
            point: [
              10,
              10,
            ],
          },
        },
      ],
    })).resolves.toMatchObject({ isError: false })

    await computer.ask({ method: 'notifications/cancelled' })
    await until({
      what: 'the yes to stand without a window',
      check: async () => {
        const { phase } = await use({ key: 'far' }) ?? {}

        return phase === 'rests'
      },
    })
    expect(await use({ key: 'far' })).toMatchObject({
      yes: {
        until: ['paying'],
        quote: 'yes to all',
      },
    })

    await ownerPresses({
      key: 'far',
      action: 'take-yes-back',
    })
    expect(await use({ key: 'far' })).toBeUndefined()
    await expect(quoteOwner(yes)).resolves.toMatchObject({ isError: true })
    await computer.look()
    await expect(computer.act({ actions: [CONFIRM] })).resolves.toMatchObject({ isError: true })
  },
)

test(
  'a yes up to payment stops at every press that may pay',
  async () => {
    const { computer } = await start({ key: 'pays' })
    await computer.look()
    await ownerWrites({
      key: 'pays',
      text: 'Yes to all up to payment',
    })
    await expect(quoteOwner({
      computer,
      quote: 'yes to all',
      all: true,
    })).resolves.toMatchObject({ isError: false })

    const next = { click: { name: 'Next' } }
    const pay = { click: { name: 'Pay now' } }
    const space = { key: 'space' }
    const enter = { key: 'enter' }

    for (const {
      page = 'menu',
      buttons,
      cut = '',
      query,
      action,
      passes = false,
    } of [
        {
          buttons: ['Confirm booking'],
          action: CONFIRM,
          passes: true,
        },
        {
          buttons: ['Confirm booking'],
          action: CONFIRM,
          page: 'checkout',
        },
        {
          buttons: [
            'Confirm booking',
            'Pay now',
          ],
          action: CONFIRM,
        },
        {
          buttons: ['Confirm booking'],
          action: CONFIRM,
          query: 'address|confirm',
        },
        {
          buttons: ['Confirm booking'],
          action: CONFIRM,
          cut: 'Partial accessibility context',
        },
        {
          buttons: ['Pay now'],
          action: pay,
        },
        {
          buttons: ['Pay now'],
          action: space,
        },
        {
          buttons: ['Pay now'],
          action: enter,
        },
        {
          buttons: ['Next'],
          action: next,
          passes: true,
        },
        {
          buttons: ['Next'],
          action: space,
          passes: true,
        },
        {
          buttons: ['Next'],
          action: enter,
          passes: true,
        },
      ]) {
      driver.write({
        name: 'window',
        text: [
          'Current view 0 · window 31',
          `- [1] AXTextField "Address and search bar" = "shop.example/${page}"`,
          ...buttons.map((
            button,
            index,
          ) => `- [${index + 2}] AXButton "${button}"`),
          cut,
        ].join('\n'),
      })
      await computer.look({ query })
      const { isError } = await computer.act({ actions: [action] })
      expect(
        isError,
        JSON.stringify({
          page,
          buttons,
          cut,
          query,
          action,
        }),
      ).toBe(!passes)
    }
  },
)

test(
  'an agent cannot quote itself or Titan, also when it signs as the owner',
  async () => {
    const {
      worker,
      computer,
    } = await start({ key: 'quotes' })
    await computer.look()
    await computer.act({ actions: [CONFIRM] })
    const agent = titan.as({ session: worker })
    const words = 'yes, confirm the booking now'
    await agent.run({
      args: [
        'task',
        'note',
        words,
        '--about',
        'update',
      ],
    })
    await agent.run({
      args: [
        'reply',
        'quotes',
        '--text',
        words,
        '--actor',
        'cli',
      ],
    }).catch(() => undefined)
    await titan.as({
      session: worker,
      env: {
        ...worker.env,
        OTHRYS_ACTOR: 'cli',
      },
    }).run({
      args: [
        'reply',
        'quotes',
        '--text',
        words,
      ],
    })
      .catch(() => undefined)
    await expect(quoteOwner({
      computer,
      quote: words,
    })).resolves.toMatchObject({ isError: true })
    expect(timesPressed({ label: 'Confirm booking' })).toBe(0)
  },
)

test(
  'a call is refused as a whole, so nothing before the refused step is sent',
  async () => {
    const { computer } = await start({ key: 'secrets' })
    await computer.look()

    await expect(computer.act({
      actions: [
        {
          type: {
            name: 'Name',
            value: 'Ada',
          },
        },
        {
          type: {
            name: 'Password',
            value: 'hunter2',
          },
        },
      ],
    })).resolves.toMatchObject({ isError: true })
    expect(driver.steps()).toEqual([])
  },
)

test(
  'an agent learns nothing of the windows it did not choose',
  async () => {
    const { computer } = await start({ key: 'nothing-of-others' })
    const window = ({ titled }: { titled: string }) => computer.tool({
      name: 'window',
      args: { titled },
    })
    const look = ({ window }: { window?: number } = {}) => computer.tool({
      name: 'computer',
      args: { window },
    })
    driver.windows({
      windows: [
        ...TWO_WINDOWS,
        PRIVATE,
        {
          window_id: 41,
          title: 'Table plan',
        },
      ],
    })
    const heard: string[] = []

    const hears = async ({ asked }: { asked: ReturnType<typeof look> }) => {
      const answer = await asked
      heard.push(answer.text)

      return answer
    }

    const apps = await hears({ asked: computer.tool({ name: 'apps' }) })
    expect(apps.text).toContain('"app":"Google Chrome","pid":1369,"windows":4')
    const selected = await hears({
      asked: computer.tool({
        name: 'apps',
        args: { select: 1369 },
      }),
    })
    expect(selected.text).toContain('no window of it is yours')

    for (const asked of [
      look(),
      look({ window: PRIVATE.window_id }),
      window({ titled: 'pay' }),
      window({ titled: 'no such title' }),
      window({ titled: 'table' }),
    ]) {
      await expect(hears({ asked })).resolves.toMatchObject({
        isError: true,
        pictures: 0,
      })
    }

    await expect(hears({ asked: window({ titled: 'casa oliva' }) })).resolves.toMatchObject({ isError: false })
    await expect(hears({ asked: look() })).resolves.toMatchObject({
      isError: false,
      pictures: 1,
    })
    await expect(hears({ asked: look({ window: 33 }) })).resolves.toMatchObject({ isError: true })
    expect(heard.join('\n')).toContain('Book a table')
    expect(heard.join('\n')).not.toMatch(/Payroll|Other table|Table plan|Recents/)
  },
)

test(
  'a task gets a window of its own in a running app, behind the others and without bringing one back',
  async () => {
    const { computer } = await start({ key: 'own-window' })
    const launch = ({ name }: { name: string }) => computer.tool({
      name: 'apps',
      args: { launch: name },
    })
    driver.windows({
      windows: [
        {
          ...PRIVATE,
          is_on_screen: false,
        },
      ],
    })
    await expect(launch({ name: 'Google Chrome' })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('hidden'),
    })
    const open = () => computer.tool({
      name: 'window',
      args: { new: true },
    })
    driver.windows({ windows: [PRIVATE] })
    driver.write({ name: 'sister' })
    await launch({ name: 'google chrome' })
    await expect(open()).resolves.toMatchObject({ text: expect.stringContaining('would take their keyboard') })
    expect(driver.hands()).toEqual([])
    driver.clear()
    driver.windows({ windows: [PRIVATE] })

    await launch({ name: 'Google Chrome' })
    await expect(open()).resolves.toMatchObject({ isError: false })
    const own = await computer.tool({ name: 'computer' })
    expect(own).toMatchObject({
      isError: false,
      text: expect.stringContaining('New Tab'),
    })
    expect(own.text).not.toContain('Payroll')
    expect(driver.launched()).toEqual([])

    await computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({ text: expect.stringContaining('New Tab') })
    expect((await computer.tool({ name: 'apps' })).text).toContain('"yours":[50]')

    const secondWindow = await open()
    expect(secondWindow).toMatchObject({
      isError: false,
      text: expect.stringContaining('is new and yours'),
    })
    await expect(computer.act({ actions: [{ click: { name: 'Name' } }] })).resolves.toMatchObject({ text: expect.stringContaining('lists no such control') })
    await computer.tool({ name: 'computer' })
    await expect(computer.tool({
      name: 'computer',
      args: {
        window: 50,
        actions: [{ click: { name: 'Name' } }],
      },
    })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('Look at the other one first'),
    })
    expect(driver.steps()).toEqual([])

    await launch({ name: 'Calculator' })
    expect(driver.launched()).toEqual(['/System/Applications/Calculator.app'])
    await expect(launch({ name: 'No such app' })).resolves.toMatchObject({ isError: true })
  },
)

test(
  'a task closes and sizes the window it opened, and no other',
  async () => {
    const { computer } = await start({ key: 'close-and-size' })
    const window = ({ args }: { args: Record<string, unknown> }) => computer.tool({
      name: 'window',
      args,
    })
    const size = [
      800,
      600,
    ]
    const press = ({ name }: { name: string }) => computer.act({ actions: [{ click: { name } }] })
    driver.windows({ windows: [PRIVATE] })
    await computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await window({ args: { titled: 'Payroll' } })
    await computer.tool({ name: 'computer' })
    await expect(window({ args: { size } })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('only of a window you opened'),
    })
    await expect(press({ name: 'Close window' })).resolves.toMatchObject({ text: expect.stringContaining('needs the owner\'s own words') })
    expect(driver.steps()).toEqual([])
    expect(driver.hands()).toEqual([])

    await window({ args: { new: true } })
    await computer.tool({ name: 'computer' })

    for (const wrong of [
      [800],
      [
        0,
        600,
      ],
      '800x600',
    ]) {
      await expect(window({ args: { size: wrong } })).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('two whole numbers'),
      })
    }

    await expect(window({ args: { size } })).resolves.toMatchObject({ isError: false })
    expect(driver.hands().filter(({ name }) => name === 'set_window_frame')).toEqual([
      expect.objectContaining({
        pid: 1369,
        window_id: 50,
        x: 0,
        y: 0,
        width: 800,
        height: 600,
      }),
    ])

    await computer.tool({ name: 'computer' })
    await expect(press({ name: 'Make window full screen' })).resolves.toMatchObject({ text: expect.stringContaining('needs the owner\'s own words') })
    await expect(press({ name: 'Minimize window' })).resolves.toMatchObject({ isError: false })
    expect(driver.steps().at(-1)?.action).toEqual({ click: { row: 5 } })
    driver.write({ name: 'closes' })
    await expect(press({ name: 'Close window' })).resolves.toMatchObject({ text: expect.stringContaining('Your window is closed') })
    expect(driver.steps().at(-1)?.action).toEqual({ click: { row: 3 } })
  },
)

for (const {
  when,
  file,
  after,
} of [
    {
      when: 'stays open without a window',
      file: 'closes',
      after: 'no visible window',
    },
    {
      when: 'ends with it',
      file: 'quits',
      after: 'No app with this number runs',
    },
  ]) {
  test(
    `a query finds the button that closes the window, and the press counts as done when the app ${when}`,
    async () => {
      const { computer } = await start({ key: `closes-${file}` })
      driver.write({
        name: 'app',
        text: 'Activity Monitor',
      })
      driver.windows({
        windows: [
          {
            window_id: 50,
            title: 'Activity Monitor',
          },
        ],
      })
      await computer.tool({
        name: 'apps',
        args: { launch: 'Rechner' },
      })
      const found = await computer.tool({
        name: 'computer',
        args: { query: 'Close' },
      })
      expect(found.text).toContain('- [3] AXButton "Close window"')
      expect(found.text).not.toContain('Minimize window')

      driver.write({ name: file })
      const closed = await computer.act({ actions: [{ click: { name: 'Close window' } }] })
      expect(driver.steps().at(-1)?.action).toEqual({ click: { row: 3 } })
      expect(closed).toMatchObject({
        isError: false,
        text: 'Your window is closed.',
        pictures: 0,
      })
      await expect(computer.tool({
        name: 'apps',
        args: { select: 1369 },
      })).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining(after),
      })
    },
  )
}

for (const {
  app,
  isBrowser,
} of [
    {
      app: 'Activity Monitor',
      isBrowser: false,
    },
    {
      app: 'Google Chrome',
      isBrowser: true,
    },
  ]) {
  test(
    `an agent that minimized its only window of ${app} hears that, and not that something failed`,
    async () => {
      const { computer } = await start({ key: `minimizes-${isBrowser}` })
      const own = {
        window_id: 50,
        title: app,
      }
      driver.write({
        name: 'app',
        text: app,
      })
      driver.windows({ windows: [isBrowser ? PRIVATE : own] })
      await computer.tool({
        name: 'apps',
        args: { launch: 'Rechner' },
      })

      if (isBrowser) {
        await computer.tool({
          name: 'window',
          args: { new: true },
        })
        driver.windows({ windows: [own] })
      }

      await computer.tool({ name: 'computer' })
      driver.write({ name: 'hides' })
      await expect(computer.act({ actions: [{ click: { name: 'Minimize window' } }] })).resolves.toMatchObject({
        isError: false,
        text: expect.stringContaining('Your window is minimized'),
        pictures: 0,
      })
    },
  )
}

for (const {
  how,
  file,
} of [
    {
      how: 'at once',
      file: 'closes',
    },
    {
      how: 'slowly',
      file: 'fades',
    },
  ]) {
  test(
    `an agent that closes one of several browser windows hears just that when it goes ${how}`,
    async () => {
      const { computer } = await start({ key: `closes-one-${file}` })
      driver.windows({ windows: [PRIVATE] })
      await computer.tool({
        name: 'apps',
        args: { select: 1369 },
      })
      await computer.tool({
        name: 'window',
        args: { new: true },
      })
      await computer.tool({ name: 'computer' })
      driver.write({ name: file })
      await expect(computer.act({ actions: [{ click: { name: 'Close window' } }] })).resolves.toMatchObject({
        isError: false,
        text: 'Your window is closed.',
        pictures: 0,
      })
    },
  )
}

test(
  'an app that has just one window and opens no other is chosen with it',
  async () => {
    const { computer } = await start({ key: 'one-window' })
    driver.write({
      name: 'app',
      text: 'Activity Monitor',
    })
    await computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({ isError: false })
    await expect(computer.tool({
      name: 'window',
      args: { new: true },
    })).resolves.toMatchObject({ isError: true })
    expect(driver.hands()).toEqual([])
  },
)

test(
  'a browser’s start page stays hidden until another page is there, and its picture for that answer too',
  async () => {
    const { computer } = await start({ key: 'start-page' })

    const startPage = ({ address = '' }: { address?: string }) => driver.write({
      name: 'window',
      text: [
        'Current view 0 · window 31',
        '- [0] AXWindow "Start Page"',
        '- [3] AXLink "Favourite of the owner"',
        `- [5] AXTextField "Address and search bar"${address}`,
      ].join('\n'),
    })
    const type = {
      type: {
        name: 'Address and search bar',
        value: 'news.example',
      },
    }
    const hidden = {
      text: expect.not.stringContaining('Favourite'),
      pictures: 0,
    }
    startPage({})
    await expect(computer.look()).resolves.toMatchObject(hidden)
    await expect(computer.act({ actions: [type] })).resolves.toMatchObject(hidden)

    startPage({ address: ' = "news.example"' })

    for (const args of [
      {},
      { query: 'favourite' },
      { image_only: true },
    ]) {
      await expect(computer.tool({
        name: 'computer',
        args,
      })).resolves.toMatchObject(hidden)
    }

    await computer.tool({ name: 'computer' })
    driver.write({
      name: 'arrives',
      text: [
        'Current view 0 · window 31',
        '- [5] AXTextField "Address and search bar" = "news.example"',
        '- [10] AXWebArea "News of today"',
      ].join('\n'),
    })
    await expect(computer.act({
      actions: [
        type,
        { key: 'enter' },
      ],
    })).resolves.toMatchObject({
      ...hidden,
      text: expect.stringMatching(/News of today[\s\S]*next look/),
    })
    await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({
      text: expect.stringContaining('News of today'),
      pictures: 1,
    })
  },
)

test(
  'a start page whose page row has no name stays hidden when an address is only typed',
  async () => {
    const { computer } = await start({ key: 'nameless-start-page' })
    const startPage = ({ address = '' }: { address?: string }) => driver.write({
      name: 'window',
      text: [
        'Current view 0 · window 31',
        '- [3] AXLink "Favourite of the owner"',
        `- [5] AXTextField "Address and search bar"${address}`,
        '- [10] AXWebArea',
      ].join('\n'),
    })
    const hidden = {
      text: expect.not.stringContaining('Favourite'),
      pictures: 0,
    }

    startPage({})
    await expect(computer.look()).resolves.toMatchObject(hidden)
    startPage({ address: ' = "news.example"' })
    await expect(computer.look()).resolves.toMatchObject(hidden)
  },
)

test(
  'with no site kept closed the start page stays hidden too, and a page whose address was cleared comes back with it',
  async () => {
    await keepClosed({ entries: [] })

    try {
      const { computer } = await start({ key: 'cleared-address' })
      const look = () => computer.tool({ name: 'computer' })
      const shows = ({
        page,
        address = '',
      }: {
        page?: string
        address?: string
      }) => driver.write({
        name: 'window',
        text: [
          'Current view 0 · window 31',
          `- [5] AXTextField "Address and search bar"${address}`,
          ...page ? [`- [10] AXWebArea "${page}"`] : [],
          '- [11] AXStaticText = "Favourite of the owner"',
        ].join('\n'),
      })
      const news = {
        page: 'News of today',
        address: ' = "news.example"',
      }
      const hidden = {
        text: expect.not.stringContaining('Favourite'),
        pictures: 0,
      }
      const seen = {
        text: expect.stringContaining('News of today'),
        pictures: 1,
      }

      shows({})
      await expect(computer.look()).resolves.toMatchObject(hidden)
      shows(news)
      await look()
      await expect(look()).resolves.toMatchObject(seen)

      shows({ page: news.page })
      await expect(look()).resolves.toMatchObject(hidden)
      shows(news)
      await expect(look()).resolves.toMatchObject(seen)
    } finally {
      await keepClosed({
        entries: [
          'passwords',
          'banks',
        ],
      })
    }
  },
)

test(
  'an agent stays in its window whatever the driver shows, and hears when it is closed',
  async () => {
    const { computer } = await start({ key: 'shown-by-itself' })
    const tab = { actions: [{ key: 'tab' }] }
    driver.windows({ windows: [PRIVATE] })
    await computer.tool({
      name: 'apps',
      args: { launch: 'Google Chrome' },
    })
    await computer.tool({
      name: 'window',
      args: { new: true },
    })
    await computer.tool({ name: 'computer' })
    driver.windows({
      windows: [
        {
          window_id: 50,
          title: 'New Tab',
        },
        PRIVATE,
        {
          window_id: 60,
          title: 'Opened by the owner',
        },
      ],
    })
    const meanwhile = await computer.act(tab)
    expect(meanwhile.text).toContain('window 50')
    expect(meanwhile.text).not.toMatch(/Payroll|Opened by the owner/)

    driver.windows({
      windows: [
        {
          window_id: 50,
          title: 'New Tab',
        },
        PRIVATE,
        {
          window_id: 60,
          title: 'Opened by the owner',
        },
        {
          window_id: 61,
          title: 'Opened by the owner too',
        },
      ],
    })
    driver.write({
      name: 'unsettled',
      text: 'Windows are still changing. Observe again before continuing.',
    })
    await expect(computer.act(tab)).resolves.toMatchObject({ text: expect.stringContaining('Observe again') })
    driver.write({
      name: 'unsettled',
      text: 'window outside authorized app. Observe again before deciding whether to retry.',
    })
    await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({ text: expect.stringContaining('Observe again') })
    await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({
      isError: false,
      text: expect.stringContaining('window 50'),
    })

    driver.windows({
      windows: [
        PRIVATE,
        {
          window_id: 50,
          title: 'New Tab',
        },
      ],
    })
    await computer.tool({ name: 'computer' })
    driver.write({ name: 'closes' })
    const closed = await computer.act(tab)
    expect(closed).toMatchObject({
      text: expect.stringContaining('Your window is closed'),
      pictures: 0,
    })
    expect(closed.text).not.toMatch(/Payroll|window 40/)
    await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({ isError: true })
  },
)

test(
  'a second task waits for the window and has to look again when it is its turn',
  async () => {
    const first = await start({ key: 'first' })
    const second = await start({ key: 'second' })
    const typing = [
      {
        type: {
          name: 'Name',
          value: 'Ada',
        },
      },
    ]
    await first.computer.look()
    await first.computer.act({ actions: typing })
    await second.computer.look()
    const waiting = second.computer.act({ actions: typing })
    const { id } = await titan.task({ key: 'first' })
    await until({
      what: 'the second task to wait',
      check: async () => ((await use({ key: 'second' }))?.waitsFor as { task: string } | undefined)?.task === id,
    })
    expect((await picture({ key: 'second' })).status).toBe(200)

    await first.computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await expect(waiting).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('Look again'),
    })
    await expect(second.computer.act({ actions: typing })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('Look again'),
    })
    expect(timesPressed({ label: 'Name' })).toBe(1)
    await second.computer.tool({ name: 'computer' })
    const sent = await second.computer.act({ actions: typing })
    expect(sent.isError).toBe(false)
  },
)

test(
  'Stop ends a text in the middle, holds over a restart and only the owner lifts it',
  async () => {
    const {
      worker,
      computer,
    } = await start({ key: 'stop' })
    await computer.look()
    const typing = computer.act({
      actions: [
        {
          type: {
            name: 'Name',
            value: LONG,
          },
        },
      ],
    })
    await until({
      what: 'the first letters',
      check: () => driver.read({ name: 'typed' }).length > 5,
    })
    await ownerPresses({
      key: 'stop',
      action: 'stop',
    })
    await expect(typing).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('stopped'),
    })
    const typed = driver.read({ name: 'typed' })
    expect(typed.length).toBeLessThan(LONG.length)
    expect((await picture({ key: 'stop' })).status).toBe(404)

    await othrys.restart({ restored: titan })
    await expect(computer.look()).resolves.toMatchObject({ text: expect.stringContaining('stopped') })
    expect(driver.read({ name: 'typed' })).toBe(typed)
    await expect(titan.as({ session: worker }).refused({
      args: [
        'computer',
        '--task',
        'stop',
        '--do',
        'go-on',
      ],
    })).resolves.toMatchObject({ code: 'FORBIDDEN' })

    await ownerPresses({
      key: 'stop',
      action: 'go-on',
    })
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
  },
)

test(
  'a Stop while a call still starts holds, and so does one before the task used the computer',
  async () => {
    const { computer } = await start({ key: 'early' })
    driver.write({ name: 'slow' })
    const first = computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await until({
      what: 'the call to wait for the Mac’s answer',
      check: async () => driver.read({ name: 'asked' }) !== '',
    })
    await ownerPresses({
      key: 'early',
      action: 'stop',
    })
    driver.clear()
    await expect(first).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('stopped'),
    })
    expect(await use({ key: 'early' })).toMatchObject({ phase: 'stopped' })
    await expect(computer.look()).resolves.toMatchObject({ text: expect.stringContaining('stopped') })

    const later = await start({ key: 'unused' })
    await ownerPresses({
      key: 'unused',
      action: 'stop',
    })
    await expect(later.computer.look()).resolves.toMatchObject({ text: expect.stringContaining('stopped') })
    switchComputer({
      titanId: titan.id,
      on: false,
    })
    await until({
      what: 'the switch to count',
      check: async () => (await later.computer.ask({ method: 'ping' })).status === 403,
    })
    switchComputer({
      titanId: titan.id,
      on: true,
    })
    await until({
      what: 'the switch to count again',
      check: async () => (await later.computer.ask({ method: 'ping' })).status === 200,
    })
    await expect(later.computer.look()).resolves.toMatchObject({ text: expect.stringContaining('stopped') })
    await titan.owner({
      args: [
        'outcome',
        'unused',
        'done',
      ],
    })
    expect(await use({ key: 'unused' })).toBeUndefined()
    await ownerPresses({
      key: 'early',
      action: 'go-on',
    })
  },
)

test(
  'while the owner has a window, no other task sees it',
  async () => {
    const mine = await start({ key: 'mine-now' })
    const other = await start({ key: 'curious' })
    await mine.computer.look()
    await ownerPresses({
      key: 'mine-now',
      action: 'take-over',
    })
    const seen = await other.computer.look()
    expect(seen).toMatchObject({
      isError: true,
      pictures: 0,
    })
    expect(seen.text).not.toContain('Book a table')
    await ownerPresses({
      key: 'mine-now',
      action: 'give-back',
    })
    await expect(other.computer.look()).resolves.toMatchObject({
      isError: false,
      pictures: 1,
    })
  },
)

test(
  'while the owner has its window, an agent can still list the apps and choose none',
  async () => {
    const { computer } = await start({ key: 'lists-only' })
    driver.windows({ windows: [PRIVATE] })
    await computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await computer.tool({
      name: 'window',
      args: { new: true },
    })
    await computer.tool({ name: 'computer' })
    await expect(computer.tool({ name: 'apps' })).resolves.toMatchObject({ text: expect.stringContaining('"yours":[50]') })
    await ownerPresses({
      key: 'lists-only',
      action: 'take-over',
    })
    await expect(computer.tool({ name: 'apps' })).resolves.toMatchObject({
      isError: false,
      text: expect.stringMatching(/"app":"Google Chrome","pid":1369,"windows":\d\}/),
    })

    for (const args of [
      { select: 1369 },
      { launch: 'Google Chrome' },
    ]) {
      await expect(computer.tool({
        name: 'apps',
        args,
      })).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('took this window over'),
      })
    }

    await ownerPresses({
      key: 'lists-only',
      action: 'give-back',
    })
  },
)

test(
  'an agent that selects its app again goes on in the window it used last, or in the one its owner gave back',
  async () => {
    const { computer } = await start({ key: 'goes-on' })
    const call = ({
      name,
      args,
    }: {
      name: string
      args?: Record<string, unknown>
    }) => computer.tool({
      name,
      args,
    })

    const selectAndLook = async () => {
      await call({
        name: 'apps',
        args: { select: 1369 },
      })

      return await call({ name: 'computer' })
    }

    driver.windows({ windows: [PRIVATE] })
    await selectAndLook()

    for (const window of [
      50,
      62,
    ]) {
      await call({
        name: 'window',
        args: { new: true },
      })
      await expect(call({ name: 'computer' })).resolves.toMatchObject({ text: expect.stringContaining(`window ${window}`) })
    }

    await call({
      name: 'computer',
      args: { window: 50 },
    })
    await expect(selectAndLook()).resolves.toMatchObject({ text: expect.stringContaining('window 50') })

    await call({
      name: 'window',
      args: { titled: PRIVATE.title },
    })
    await call({ name: 'computer' })
    await ownerPresses({
      key: 'goes-on',
      action: 'take-over',
    })
    await ownerPresses({
      key: 'goes-on',
      action: 'give-back',
    })
    await expect(selectAndLook()).resolves.toMatchObject({ text: expect.stringContaining(`window ${PRIVATE.window_id}`) })
    await expect(selectAndLook()).resolves.toMatchObject({ text: expect.stringContaining('window 50') })
  },
)

test(
  'the owner gets the window from every task that looked at it or works in it',
  async () => {
    const mine = await start({ key: 'only-looked' })
    const other = await start({ key: 'at-work' })
    const typing = {
      type: {
        name: 'Name',
        value: LONG,
      },
    }
    await mine.computer.look()
    await other.computer.look()
    const third = await start({ key: 'in-line' })
    await third.computer.look()
    const working = other.computer.act({ actions: [typing] })
    await until({
      what: 'the first letters',
      check: () => driver.read({ name: 'typed' }).length > 5,
    })
    const turn = new AbortController()
    const inLine = third.computer.act({
      signal: turn.signal,
      actions: [{ key: 'tab' }],
    })
    await until({
      what: 'the third task to wait',
      check: async () => (await use({ key: 'in-line' }))?.phase === 'waits',
    })
    await ownerPresses({
      key: 'only-looked',
      action: 'take-over',
    })
    const { id } = await titan.task({ key: 'only-looked' })
    expect(await use({ key: 'in-line' })).toMatchObject({ waitsFor: { task: id } })
    turn.abort()
    await expect(inLine).rejects.toThrow()
    await expect(working).resolves.toMatchObject({ isError: true })
    expect(driver.read({ name: 'typed' }).length).toBeLessThan(LONG.length)
    await ownerPresses({
      key: 'only-looked',
      action: 'give-back',
    })

    await other.computer.look()
    await mine.computer.look()
    await ownerPresses({
      key: 'only-looked',
      action: 'take-over',
    })
    const reload = other.computer.act({ actions: [{ click: { name: 'Reload' } }] })
    await expect(reload).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('took this window over'),
    })
    expect(driver.steps()).toEqual([])
    await ownerPresses({
      key: 'only-looked',
      action: 'give-back',
    })
  },
)

test(
  'a Stop leaves the window the owner took over theirs, and holds for the agent after they give it back',
  async () => {
    const {
      worker,
      computer,
    } = await start({ key: 'stop-theirs' })
    const other = await start({ key: 'wants-it' })
    await computer.look()
    await ownerPresses({
      key: 'stop-theirs',
      action: 'take-over',
    })
    await titan.as({ session: worker }).run({
      args: [
        'computer',
        '--task',
        'stop-theirs',
        '--do',
        'stop',
      ],
    })
    expect(await use({ key: 'stop-theirs' })).toMatchObject({ phase: 'owner' })
    await othrys.restart({ restored: titan })
    const { id } = await titan.task({ key: 'stop-theirs' })
    const { uses } = await titan.owner({ args: ['computer'] })
    expect((uses as Record<string, unknown>[]).filter(({ task }) => task === id)).toMatchObject([{ phase: 'owner' }])
    await expect(other.computer.look()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('took this window over'),
    })

    await ownerPresses({
      key: 'stop-theirs',
      action: 'give-back',
    })
    await expect(computer.look()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('stopped'),
    })
    await ownerPresses({
      key: 'stop-theirs',
      action: 'go-on',
    })
    await expect(computer.look()).resolves.toMatchObject({ isError: false })

    for (const action of [
      'take-over',
      'stop',
      'go-on',
    ]) {
      await ownerPresses({
        key: 'stop-theirs',
        action,
      })
    }

    await expect(computer.look()).resolves.toMatchObject({ text: expect.stringContaining('took this window over') })
    await ownerPresses({
      key: 'stop-theirs',
      action: 'give-back',
    })
  },
)

test(
  'the owner takes the window over, and the agent’s hands and eyes stay off until they give it back',
  async () => {
    const {
      worker,
      computer,
    } = await start({ key: 'mine' })
    await computer.look()
    const typing = computer.act({
      actions: [
        {
          type: {
            name: 'Name',
            value: LONG,
          },
        },
      ],
    })
    await until({
      what: 'the first letters',
      check: () => driver.read({ name: 'typed' }).length > 5,
    })
    await expect(titan.as({ session: worker }).refused({
      args: [
        'computer',
        '--task',
        'mine',
        '--do',
        'take-over',
      ],
    }))
      .resolves.toMatchObject({ code: 'FORBIDDEN' })
    await ownerPresses({
      key: 'mine',
      action: 'take-over',
    })
    await expect(typing).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('took this window over'),
    })
    const typed = driver.read({ name: 'typed' })
    expect(typed.length).toBeLessThan(LONG.length)
    await expect(computer.look()).resolves.toMatchObject({ isError: true })
    expect(await use({ key: 'mine' })).toMatchObject({
      app: 'Google Chrome',
      phase: 'owner',
    })
    expect((await picture({ key: 'mine' })).status).toBe(200)

    await ownerPresses({
      key: 'mine',
      action: 'show',
    })
    expect(driver.read({ name: 'front' })).toBe('31')

    // KEEP: The agent goes on by itself after a restart, and what the owner typed may still be in the window.
    await othrys.restart({ restored: titan })
    const other = await start({ key: 'later-on' })

    for (const agent of [
      computer,
      other.computer,
    ]) {
      await expect(agent.look()).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('took this window over'),
      })
    }

    expect(await use({ key: 'mine' })).toMatchObject({ phase: 'owner' })
    await ownerPresses({
      key: 'mine',
      action: 'give-back',
    })
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
    expect(driver.read({ name: 'typed' })).toBe(typed)
  },
)

test(
  'the owner presses and types in the picture, past every rule, and only while they have the window',
  async () => {
    const { computer } = await start({ key: 'hands' })
    await computer.look()
    const does = async ({ ...how }: {
      input: unknown
      token?: string
    }) => (await ownersHand({
      key: 'hands',
      ...how,
    })).status
    const press = {
      press: {
        x: 0.5,
        y: 1,
      },
    }
    await picture({ key: 'hands' })
    expect(await does({ input: press })).toBe(409)

    await ownerPresses({
      key: 'hands',
      action: 'take-over',
    })
    expect(await does({ input: press })).toBe(200)
    expect(await does({ input: { text: 'my own password' } })).toBe(200)
    expect(await does({
      input: {
        key: 'v',
        modifiers: ['cmd'],
      },
    })).toBe(200)
    expect(driver.hands()).toMatchObject([
      {
        name: 'click',
        x: 500,
        y: 673,
      },
      {
        name: 'type_text',
        text: 'my own password',
      },
      {
        name: 'press_key',
        key: 'v',
        modifiers: ['cmd'],
      },
    ])
    expect(await does({
      input: press,
      token: 'wrong',
    })).toBe(401)
    expect(await does({
      input: {
        press: {
          x: 2,
          y: 0,
        },
      },
    })).toBe(400)
  },
)

test(
  'what the owner types waits until their window is the one that gets the keys',
  async () => {
    const { computer } = await start({ key: 'sister-hands' })
    await computer.look()
    await ownerPresses({
      key: 'sister-hands',
      action: 'take-over',
    })
    driver.write({ name: 'sister' })
    const text = { text: 'my own password' }
    const enter = {
      key: 'enter',
      modifiers: [],
    }

    for (const input of [
      text,
      enter,
    ]) {
      await expect(ownersHand({
        key: 'sister-hands',
        input,
      })).resolves.toMatchObject({ refused: expect.stringContaining('Open on the Mac') })
    }

    expect(driver.hands()).toEqual([])
    await ownersHand({
      key: 'sister-hands',
      input: {
        press: {
          x: 0.5,
          y: 0.5,
        },
      },
    })
    await ownerPresses({
      key: 'sister-hands',
      action: 'show',
    })
    await ownersHand({
      key: 'sister-hands',
      input: text,
    })
    expect(driver.hands().map(({ name }) => name)).toEqual([
      'click',
      'type_text',
    ])
  },
)

test(
  'a long text of the owner is typed to its end, and what waits when they give the window back is not',
  async () => {
    const { computer } = await start({ key: 'long-hands' })
    await computer.look()
    await ownerPresses({
      key: 'long-hands',
      action: 'take-over',
    })
    const long = ownersHand({
      key: 'long-hands',
      input: { text: LONG_BY_HAND },
    })
    await until({
      what: 'the first letters',
      check: () => driver.read({ name: 'typed' }).length > 5,
    })
    const late = ownersHand({
      key: 'long-hands',
      input: { text: 'too late' },
    })
    await ownerPresses({
      key: 'long-hands',
      action: 'give-back',
    })
    await expect(long).resolves.toEqual({
      status: 200,
      refused: undefined,
    })
    await expect(late).resolves.toMatchObject({ status: 409 })
    expect(driver.read({ name: 'typed' })).toBe(LONG_BY_HAND)
    expect(driver.hands()).toMatchObject([{ text: LONG_BY_HAND }])
  },
)

test(
  'the owner’s keys follow the call that another task has running in the same app',
  async () => {
    const mine = await start({ key: 'keys-after' })
    const other = await start({ key: 'keys-before' })
    await mine.computer.look()
    driver.windows({ windows: TWO_WINDOWS })
    await other.computer.look({ titled: 'Other table' })
    const letters = 'b'.repeat(150)
    const typing = other.computer.act({
      actions: [
        {
          type: {
            name: 'Name',
            value: letters,
          },
        },
      ],
    })
    await until({
      what: 'the first letters',
      check: () => driver.read({ name: 'typed' }).length > 5,
    })
    await ownerPresses({
      key: 'keys-after',
      action: 'take-over',
    })
    await expect(ownersHand({
      key: 'keys-after',
      input: { text: 'mine' },
    })).resolves.toMatchObject({ status: 200 })
    expect(driver.read({ name: 'typed' })).toBe(letters)
    await expect(typing).resolves.toMatchObject({ isError: false })
  },
)

test(
  'two tasks work in two windows of one app at once, and their keys follow each other',
  async () => {
    const one = await start({ key: 'window-one' })
    const two = await start({ key: 'window-two' })

    const work = async ({
      computer,
      titled,
      letter,
    }: {
      computer: ReturnType<typeof askComputer>
      titled: string
      letter: string
    }) => {
      await computer.look({ titled })

      return computer.act({
        actions: [
          {
            type: {
              name: 'Name',
              value: letter.repeat(150),
            },
          },
        ],
      })
    }

    driver.windows({ windows: TWO_WINDOWS })
    await expect(Promise.all([
      work({
        computer: one.computer,
        titled: 'Casa Oliva',
        letter: 'a',
      }),
      work({
        computer: two.computer,
        titled: 'Other table',
        letter: 'b',
      }),
    ])).resolves.toMatchObject([
      { isError: false },
      { isError: false },
    ])
    expect(driver.read({ name: 'typed' })).toMatch(/^(?:a{150}b{150}|b{150}a{150})$/)
  },
)

test(
  'an agent that hangs up in the middle leaves the window alone',
  async () => {
    const { computer } = await start({ key: 'hangup' })
    await computer.look()
    const turn = new AbortController()
    const typing = computer.act({
      signal: turn.signal,
      actions: [
        {
          type: {
            name: 'Name',
            value: LONG,
          },
        },
      ],
    })
    await until({
      what: 'the first letters',
      check: () => driver.read({ name: 'typed' }).length > 5,
    })
    turn.abort()
    await expect(typing).rejects.toThrow()
    await until({
      what: 'the task to let go',
      check: async () => await use({ key: 'hangup' }) === undefined,
    })
    expect(driver.read({ name: 'typed' }).length).toBeLessThan(LONG.length)
  },
)

test(
  'loose keys wait while another window of the same app is in front, since they would land there',
  async () => {
    const { computer } = await start({ key: 'sister' })
    const typing = {
      type: {
        name: 'Address and search bar',
        value: 'shop.example',
      },
    }
    await computer.look()
    driver.write({ name: 'sister' })

    for (const actions of [
      [
        typing,
        { key: 'enter' },
      ],
      [{ key: 'pagedown' }],
      [{ shortcut: 'select_all' }],
      [
        { click: { name: 'Name' } },
        { insert: 'Ada' },
      ],
      [
        {
          type: {
            name: 'Long text',
            value: 'one\ntwo',
          },
        },
      ],
    ]) {
      await expect(computer.act({ actions })).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('Another window of this app'),
      })
    }

    expect(driver.steps()).toEqual([])
    await expect(computer.act({ actions: [typing] })).resolves.toMatchObject({ isError: false })
    driver.clear()
    await expect(computer.act({
      actions: [
        typing,
        { key: 'enter' },
      ],
    })).resolves.toMatchObject({ isError: false })
  },
)

test(
  'a list of suggestions that the browser opens does not take the agent out of its page',
  async () => {
    const { computer } = await start({ key: 'popup' })
    await computer.look()
    driver.write({ name: 'popup' })
    const typed = await computer.act({
      actions: [
        {
          type: {
            name: 'Name',
            value: 'Ada',
          },
        },
      ],
    })
    expect(typed).toMatchObject({
      isError: false,
      text: expect.stringContaining('Book a table'),
    })
    expect(typed.text).toContain('Sent = outcome unconfirmed')
    await expect(computer.act({ actions: [{ click: { name: 'Reload' } }] })).resolves.toMatchObject({ isError: false })
  },
)

test(
  'an address on this computer is written out in the address field, so the browser does not search for it',
  async () => {
    const { computer } = await start({ key: 'local-address' })

    const sent = async ({ actions }: { actions: unknown[] }) => {
      await computer.act({ actions })

      return driver.steps().at(-1)?.action
    }

    await computer.look()

    for (const [
      typed,
      opened,
    ] of [
        [
          'localhost:8123/form?a=1',
          'http://localhost:8123/form?a=1',
        ],
        [
          '127.0.0.1',
          'http://127.0.0.1',
        ],
        [
          'http://localhost:8123',
          'http://localhost:8123',
        ],
        [
          'localhost does not open',
          'localhost does not open',
        ],
        [
          'news.example',
          'news.example',
        ],
      ]) {
      const type = {
        type: {
          name: 'Address and search bar',
          value: typed,
        },
      }
      await expect(sent({ actions: [type] })).resolves.toEqual({
        type: {
          row: 5,
          value: opened,
        },
      })
    }

    await expect(sent({
      actions: [
        { click: { name: 'Address and search bar' } },
        { insert: 'localhost:8123' },
      ],
    })).resolves.toEqual({ insert: 'http://localhost:8123' })
    await expect(sent({
      actions: [
        { click: { name: 'Address and search bar' } },
        { expect: 'localhost:8123' },
      ],
    })).resolves.toEqual({ expect: 'localhost:8123' })
    await expect(sent({
      actions: [
        {
          type: {
            name: 'Name',
            value: 'localhost',
          },
        },
      ],
    })).resolves.toEqual({
      type: {
        row: 14,
        value: 'localhost',
      },
    })
  },
)

test(
  'an address takes the place of the one before and of what was typed, past the list of suggestions, and the page that comes is shown',
  async () => {
    const { computer } = await start({ key: 'address' })
    const address = 'Address and search bar'
    const listed = ({
      row,
      page,
    }: {
      row: number
      page: string
    }) => [
      'Current view 0 · window 31',
      `- [${row}] AXTextField "${address}" = "news.example"`,
      `- [10] AXWebArea "${page}"`,
    ].join('\n')
    const type = ({ value }: { value: string }) => ({
      type: {
        name: address,
        value,
      },
    })
    const typedAt = ({
      row,
      value,
    }: {
      row: number
      value: string
    }) => ({
      type: {
        row,
        value,
      },
    })
    const emptied = ({ row }: { row: number }) => ({
      set: {
        row,
        value: '',
      },
    })
    const enter = { key: 'enter' }

    const goes = async ({
      page,
      row = 5,
      actions,
    }: {
      page: string
      row?: number
      actions: unknown[]
    }) => {
      const before = driver.steps().length
      driver.write({
        name: 'arrives',
        text: listed({
          row,
          page,
        }),
      })
      const there = await computer.act({ actions })
      expect(there).toMatchObject({
        isError: false,
        text: expect.stringContaining(page),
      })
      expect(there.text).not.toContain('Stopped before')

      return driver.steps().slice(before)
        .map(({ action }) => action)
    }

    await computer.look()
    driver.write({
      name: 'suggests',
      text: address,
    })
    await expect(goes({
      page: 'News of today',
      actions: [
        type({ value: 'news.example' }),
        enter,
      ],
    })).resolves.toEqual([
      emptied({ row: 5 }),
      typedAt({
        row: 5,
        value: 'news.example',
      }),
      enter,
    ])

    // KEEP: The rows of a window can have other numbers once its field is empty.
    await computer.act({ actions: [type({ value: 'left behind' })] })
    driver.write({
      name: 'shifts',
      text: listed({
        row: 7,
        page: 'News of today',
      }),
    })
    await expect(goes({
      page: 'A shop',
      row: 7,
      actions: [
        { click: { name: address } },
        type({ value: 'shop.example' }),
        enter,
      ],
    })).resolves.toEqual([
      emptied({ row: 5 }),
      typedAt({
        row: 7,
        value: 'shop.example',
      }),
      enter,
    ])
    await expect(goes({
      page: 'Another day',
      row: 7,
      actions: [
        type({ value: 'news.example' }),
        enter,
      ],
    })).resolves.toEqual([
      emptied({ row: 7 }),
      typedAt({
        row: 7,
        value: 'news.example',
      }),
      enter,
    ])
  },
)

test(
<<<<<<< HEAD
  'an address is typed though the agent presses the field first and that press swaps it',
  async () => {
    const { computer } = await start({ key: 'pressed-address' })
    const address = 'Address and search bar'
    await computer.look()
    driver.write({
      name: 'swaps',
      text: address,
    })

    for (const target of [
      { name: address },
      { row: 5 },
    ]) {
      const heard = await computer.act({
        actions: [
          { click: target },
          {
            type: {
              ...target,
              value: 'news.example',
            },
          },
          { key: 'enter' },
        ],
      })
      expect(heard).toMatchObject({ isError: false })
      expect(driver.steps().slice(-2)
        .map(({ kind }) => kind)).toEqual([
        'type',
        'key',
      ])
    }

    await computer.act({ actions: [{ click: { name: address } }] })
    expect(driver.steps().at(-1)?.kind).toBe('click')
=======
  'an agent can close its window while the address is empty, also when the list ends before the buttons',
  async () => {
    const { computer } = await start({ key: 'close-empty' })
    await computer.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    const opened = await computer.tool({
      name: 'window',
      args: { new: true },
    })
    const own = /Window (\d+)/.exec(opened.text)?.[1]
    driver.write({
      name: `window-${own}`,
      text: [
        `Current view 0 · window ${own}`,
        '- [0] AXWindow "Start Page"',
        '- [1] AXTextField "Address and search bar"',
        '- [2] AXLink "Favourite of the owner"',
        'Partial accessibility context. Use query to find omitted controls by text.',
        ' - [3] AXButton',
        ' - [4] AXButton [help="this button also has an action to zoom the window"]',
        ' - [5] AXButton',
      ].join('\n'),
    })
    const seen = await computer.tool({ name: 'computer' })
    expect(seen.text).toContain('names no page yet')
    expect(seen.text).toContain('[3] AXButton "Close window"')
    expect(seen.text).not.toContain('Favourite')
    driver.write({ name: 'closes' })
    await expect(computer.act({ actions: [{ click: { name: 'Close window' } }] })).resolves.toMatchObject({ text: expect.stringContaining('Your window is closed') })
>>>>>>> 874d21826 (fix(computer): offer the window's buttons when a start page ends the list before them)
  },
)

test(
  'a call the driver stopped goes on by itself only in the address field, and not once the owner works in that app',
  async () => {
    const { computer } = await start({ key: 'stopped' })
    const address = 'Address and search bar'
    const type = {
      type: {
        name: address,
        value: 'news.example',
      },
    }

    const stoppedAfterOne = async ({
      suggests,
      actions,
    }: {
      suggests: string
      actions: unknown[]
    }) => {
      await computer.look()
      driver.write({
        name: 'suggests',
        text: suggests,
      })
      await expect(computer.act({ actions })).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('Stopped before action 2'),
      })
    }

    await stoppedAfterOne({
      suggests: 'Name',
      actions: [
        { click: { name: 'Name' } },
        { insert: 'Ada' },
      ],
    })
    await stoppedAfterOne({
      suggests: address,
      actions: [
        type,
        { click: { name: 'Reload' } },
      ],
    })
    await computer.act({ actions: [type] })
    await stoppedAfterOne({
      suggests: address,
      actions: [
        { click: { name: address } },
        { click: { name: 'Reload' } },
      ],
    })
    await stoppedAfterOne({
      suggests: address,
      actions: [
        { click: { name: address } },
        {
          scroll: {
            x: 300,
            y: 300,
            direction: 'down',
            amount: 1,
          },
        },
      ],
    })
    driver.write({ name: 'visits' })
    await stoppedAfterOne({
      suggests: address,
      actions: [
        { click: { name: address } },
        { insert: 'news.example' },
        { key: 'enter' },
      ],
    })
    expect(driver.steps().map(({ kind }) => kind)).toEqual([
      'click',
      'type',
      'set',
      'type',
      'click',
      'click',
      'click',
    ])
  },
)

test(
  'what the owner never wants opened stays closed, and a change of the list counts at once',
  async () => {
    const { computer } = await start({ key: 'closed' })
    await computer.look()
    expect(driver.starts().at(-1)).toMatchObject({
      reports: 'false',
      policy: { excluded_apps: { password_managers: true } },
    })

    driver.write({
      name: 'address',
      text: 'app.nubank.com.br/conta',
    })
    const bank = await computer.look()
    expect(bank.isError).toBe(true)
    expect(bank.text).not.toContain('Book a table')
    await expect(computer.act({ actions: [{ key: 'tab' }] })).resolves.toMatchObject({ isError: true })
    driver.clear()
    await computer.look()
    await expect(computer.act({
      actions: [
        {
          type: {
            name: 'Address and search bar',
            value: 'https://www.nubank.com.br',
          },
        },
      ],
    })).resolves.toMatchObject({ isError: true })
    expect(driver.steps()).toEqual([])

    await keepClosed({
      entries: [
        'banks',
        'WhatsApp',
      ],
    })
    await until({
      what: 'the driver to start with the new list',
      check: async () => {
        await computer.look()
        const {
          password_managers: hidesPasswords,
          exclude_bundle_ids: hidden,
        } = driver.starts().at(-1)!.policy.excluded_apps

        return !hidesPasswords && hidden.includes('WhatsApp')
      },
    })

    await keepClosed({ entries: [] })
    await until({
      what: 'the driver to start with an empty list',
      check: async () => {
        const { isError } = await computer.look()

        return !isError && !driver.starts().at(-1)!.policy.excluded_apps.exclude_bundle_ids.includes('WhatsApp')
      },
    })
    await keepClosed({
      entries: [
        'passwords',
        'banks',
      ],
    })
  },
)

test(
  'a driver that lost its rules is started again with them, without a restart of Othrys',
  async () => {
    const { computer } = await start({ key: 'unguarded' })
    await computer.look()
    const starts = driver.starts().length
    driver.write({ name: 'unguarded' })
    await computer.ask({ method: 'notifications/cancelled' })
    await until({
      what: 'the task to let go',
      check: async () => await use({ key: 'unguarded' }) === undefined,
    })
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
    expect(driver.starts()).toHaveLength(starts + 1)
    expect(driver.starts().at(-1)?.args).toContain('--no-permissions-gate')
  },
)

test(
  'half an answer of the driver ends that connection and not Othrys',
  async () => {
    const { computer } = await start({ key: 'garbled' })
    await computer.look()
    driver.write({ name: 'garble' })
    await expect(computer.look()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('connection'),
    })
    driver.clear()
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
  },
)

test(
  'the owner hears when the switch goes on or the list gets shorter anywhere but on the page',
  async () => {
    await keepClosed({
      entries: [
        'passwords',
        'banks',
      ],
    })
    await keepClosed({ entries: ['passwords'] })

    const lines = () => {
      const { titanMessages = [] } = loadTitan({ titanId: titan.id }).state

      return titanMessages.map(({ text }) => text).join('\n')
    }

    await until({
      what: 'the line about the shorter list',
      check: () => lines().includes('may open this again'),
    })
    expect(lines()).toContain('switched on for this Titan')
    await keepClosed({
      entries: [
        'passwords',
        'banks',
      ],
    })
  },
)

test(
  'without the Mac’s two switches an agent is told, and nothing is tried',
  async () => {
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":false}',
    })
    const { computer } = await start({ key: 'switches' })
    await expect(computer.look()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('Settings'),
    })
    const { permissions } = await titan.owner({ args: ['computer'] })
    expect(permissions).toEqual({
      accessibility: true,
      screenRecording: false,
    })
  },
)

test(
  'nothing starts the driver while every Titan has it off, also not a look at its state',
  async () => {
    const state = () => titan.owner({ args: ['computer'] })
    const { permissions } = await state()
    expect(permissions).toEqual({
      accessibility: true,
      screenRecording: true,
    })
    await titan.owner({
      args: [
        'computer',
        '--off',
      ],
    })
    await othrys.restart({ restored: titan })
    const starts = driver.starts().length
    const off = await state()
    expect(off).toMatchObject({ state: 'off' })
    expect(off).not.toHaveProperty('permissions')
    expect(driver.starts()).toHaveLength(starts)

    await titan.owner({
      args: [
        'computer',
        '--on',
      ],
    })
    await until({
      what: 'the state with the switch on',
      check: async () => (await state()).state === 'ready',
    })
    expect(driver.starts()).toHaveLength(starts + 1)
  },
)

test(
  'the driver’s window for the two switches comes up, however often its state is asked meanwhile',
  async () => {
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":false}',
    })
    await othrys.restart({ restored: titan })
    const before = driver.starts().length
    const starts = () => driver.starts().slice(before)
      .map(({ args }) => args.includes('--no-permissions-gate') ? 'without' : 'with its window')
    const state = () => titan.owner({ args: ['computer'] })
    driver.write({ name: 'opening' })
    const pressed = titan.owner({
      args: [
        'computer',
        '--on',
      ],
    })
    await until({
      what: 'the driver with its window to start',
      check: () => starts().includes('with its window'),
    })
    const looks = [
      state(),
      state(),
    ]
    // KEEP: Asked after them and answered before them, so both looks are under way when the window comes up.
    await titan.owner({
      args: [
        'rule',
        'list',
      ],
    })
    await titan.owner({
      args: [
        'rule',
        'list',
      ],
    })
    driver.open()
    await Promise.all([
      pressed,
      ...looks,
    ])
    await expect(state()).resolves.toMatchObject({ state: 'asking' })
    const asked = [
      'without',
      'with its window',
    ]
    expect(starts()).toEqual(asked)

    const ended = setUpsEnded()
    await titan.owner({
      args: [
        'computer',
        '--off',
      ],
    })
    await until({
      what: 'the set-up to end with the switch off',
      check: () => setUpsEnded() > ended,
    })
    expect(starts()).toEqual(asked)
    await titan.owner({
      args: [
        'computer',
        '--on',
      ],
    })
    await until({
      what: 'the driver with its window to start again',
      check: () => starts().length > asked.length,
    })

    // KEEP: One that ran while the Mac allowed it knows no window's title.
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":true}',
    })
    await until({
      what: 'the set-up to end',
      check: async () => (await state()).state === 'ready',
    })
    expect(starts()).toEqual([
      ...asked,
      'with its window',
      'without',
    ])
  },
)

test(
  'one press switches it on and waits for the Mac’s two switches, and another takes it away',
  async () => {
    const computer = async ({ flag }: { flag?: string } = {}) => titan.owner({
      args: [
        'computer',
        ...flag ? [flag] : [],
      ],
    })
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":false}',
    })
    await computer({ flag: '--off' })
    const off = await start({ key: 'before' }).catch((error: Error) => error)
    expect(off).toMatchObject({ message: expect.stringContaining('no computer') })

    const asks = () => driver.starts().filter(({ args }) => !args.includes('--no-permissions-gate')).length
    const asked = asks()
    await expect(computer({ flag: '--on' })).resolves.toMatchObject({ state: 'asking' })
    await until({
      what: 'the driver’s own window that asks for them',
      check: () => asks() === asked + 1,
    })
    await computer({ flag: '--off' })
    await until({
      what: 'the wait for the two switches to end',
      check: async () => (await computer()).state === 'off',
    })

    await expect(computer({ flag: '--on' })).resolves.toMatchObject({ state: 'asking' })
    const {
      worker,
      computer: agents,
    } = await start({ key: 'after' })
    await expect(agents.look()).resolves.toMatchObject({ isError: true })
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":true}',
    })
    await until({
      what: 'Othrys to notice both switches',
      check: async () => (await computer()).state === 'ready',
    })
    await expect(agents.look()).resolves.toMatchObject({ isError: false })

    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":false}',
    })
    const askedTwice = asks()
    await titan.as({ session: worker }).run({
      args: [
        'computer',
        '--on',
      ],
    })
    await until({
      what: 'the set-up by an agent to end',
      check: async () => (await computer()).state === 'not-allowed',
    })
    expect(asks()).toBe(askedTwice)
    expect(driver.starts().every(({ args }) => args.includes('--no-automation-prompts'))).toBe(true)
  },
)

test(
  'a download that is not the driver Othrys knows is not installed',
  async () => {
    const site = createServer((
      _,
      response,
    ) => response.end('something else')).listen(0)
    await once(
      site,
      'listening',
    )

    try {
      await expect(installDriver({
        release: {
          version: '0.0.1',
          bytes: 14,
          sha256: 'ab79',
          url: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`,
        },
        progress: () => {},
      })).rejects.toThrow('not the one Othrys knows')
      expect(readdirSync(join(
        othrysHome(),
        'computer',
      )).filter(name => name.startsWith('download-'))).toEqual([])
    } finally {
      site.close()
    }
  },
)

test(
  'a driver that cannot start leaves Othrys running and works once it can',
  async () => {
    const { computer } = await start({ key: 'broken' })
    await computer.look()
    driver.breakDown({ broken: true })

    try {
      await othrys.restart({ restored: titan })
      await expect(computer.look()).resolves.toMatchObject({ isError: true })
    } finally {
      driver.breakDown({ broken: false })
    }

    await expect(computer.look()).resolves.toMatchObject({ isError: false })
  },
)

test(
  'the driver gets time to read a long window, unless its own settings say how much',
  async () => {
    const path = join(
      homedir(),
      '.cua-driver',
      'config.json',
    )
    const { computer } = await start({ key: 'time-to-read' })

    const settingsAfterStart = async ({ saved }: { saved?: string }) => {
      rmSync(
        path,
        { force: true },
      )

      if (saved !== undefined) {
        writeFileSync(
          path,
          saved,
        )
      }

      await othrys.restart({ restored: titan })
      await expect(computer.look()).resolves.toMatchObject({ isError: false })

      return readFileSync(
        path,
        'utf8',
      )
    }

    const limit = { get_window_state: { timeout_ms: 10_000 } }
    expect(JSON.parse(await settingsAfterStart({}))).toEqual(limit)
    expect(JSON.parse(await settingsAfterStart({
      saved: '{"telemetry_enabled":false,"get_window_state":{"max_depth":9}}',
    }))).toEqual({
      telemetry_enabled: false,
      get_window_state: {
        ...limit.get_window_state,
        max_depth: 9,
      },
    })

    for (const saved of [
      '{"get_window_state":{"timeout_ms":3000}}',
      '{"half a file',
      'null',
      '[1,2]',
      '{"get_window_state":"slow"}',
    ]) {
      await expect(settingsAfterStart({ saved })).resolves.toBe(saved)
    }

    const dotfile = join(
      homedir(),
      'dotfiles-cua-driver.json',
    )
    writeFileSync(
      dotfile,
      '{"telemetry_enabled":false}',
    )
    rmSync(
      path,
      { force: true },
    )
    symlinkSync(
      dotfile,
      path,
    )
    await othrys.restart({ restored: titan })
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(
      dotfile,
      'utf8',
    ))).toEqual({
      telemetry_enabled: false,
      ...limit,
    })
  },
)

test(
  'a driver that died is started again, and the agent goes on after it selects its app',
  async () => {
    const { computer } = await start({ key: 'died' })
    await computer.look()
    process.kill(
      driver.starts().at(-1)!.pid,
      'SIGKILL',
    )
    await until({
      what: 'the agent to lose the window',
      check: async () => (await use({ key: 'died' }))?.app === undefined,
    })
    await expect(computer.look()).resolves.toMatchObject({
      isError: false,
      text: expect.stringContaining('Book a table'),
    })
  },
)

test(
  'a task keeps its window while the owner decides on a press',
  async () => {
    const asking = await start({ key: 'asking' })
    const other = await start({ key: 'other' })
    await asking.computer.look()
    await asking.computer.act({ actions: [CONFIRM] })
    await other.computer.look()
    const turn = new AbortController()
    const waiting = other.computer.act({
      signal: turn.signal,
      actions: [{ key: 'tab' }],
    })
    await until({
      what: 'the other task to wait',
      check: async () => (await use({ key: 'other' }))?.phase === 'waits',
    })
    turn.abort()
    await expect(waiting).rejects.toThrow()
    expect(driver.steps()).toEqual([])
  },
)

test(
  'a task that is stopped while it waits does not take the window when it becomes free',
  async () => {
    const first = await start({ key: 'has-it' })
    const waits = await start({ key: 'waits-for-it' })
    const third = await start({ key: 'comes-later' })
    const tab = { actions: [{ key: 'tab' }] }
    await first.computer.look()
    await first.computer.act(tab)
    await waits.computer.look()
    const waiting = waits.computer.act(tab)
    await until({
      what: 'the second task to wait',
      check: async () => (await use({ key: 'waits-for-it' }))?.phase === 'waits',
    })
    switchComputer({
      titanId: titan.id,
      on: false,
    })
    await expect(waiting).resolves.toMatchObject({ isError: true })
    switchComputer({
      titanId: titan.id,
      on: true,
    })
    await until({
      what: 'the switch to count again',
      check: async () => (await third.computer.ask({ method: 'ping' })).status === 200,
    })
    await third.computer.look()
    await expect(third.computer.act(tab)).resolves.toMatchObject({ isError: false })
  },
)

test(
  'the picture is the window as it is now, for the owner’s page alone',
  async () => {
    const { computer } = await start({ key: 'picture' })
    expect((await picture({ key: 'picture' })).status).toBe(404)
    await computer.look()
    const seen = await picture({ key: 'picture' })
    expect(seen.headers.get('content-type')).toBe('image/jpeg')
    expect(seen.headers.get('cache-control')).toBe('no-store')

    const together = await Promise.all([
      picture({ key: 'picture' }),
      picture({ key: 'picture' }),
      picture({ key: 'picture' }),
    ])
    expect(together.map(({ status }) => status)).toEqual([
      200,
      200,
      200,
    ])

    driver.write({ name: 'locked' })
    await expect((await picture({ key: 'picture' })).json()).resolves.toEqual({ missing: 'locked' })

    const { id } = await titan.task({ key: 'picture' })
    const stranger = await fetch(pictureAddress({ id }))
    expect(stranger.status).toBe(401)
  },
)

test(
  'a name that is also a built-in property of objects is no tool, no press and no shortcut',
  async () => {
    const { computer } = await start({ key: 'built-in' })
    await computer.look()
    await expect(computer.tool({ name: 'constructor' })).resolves.toMatchObject({
      isError: true,
      text: 'Unknown tool constructor',
    })
    await expect(computer.tool({
      name: 'owner_said',
      args: {
        press: 'constructor',
        quote: 'yes, please press constructor',
      },
    })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('did not find these words'),
    })
    await expect(computer.act({ actions: [{ shortcut: 'constructor' }] })).resolves.toMatchObject({ isError: true })
    expect(await use({ key: 'built-in' })).toMatchObject({ line: 'Uses a shortcut' })
  },
)
