// Runs for: apps/server/computer, apps/server/cli/commands/computer.ts, apps/web/src/computer, apps/web/src/settings/computer.tsx, apps/web/src/tasks/card.tsx
// Holds: the owner sees from a card what its agent does with the computer, watches it, stops it and lets it go on, watches the task another one waits for, works in the picture on a computer and a phone while they have the window, and sets it all up with one switch.
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, removeBrowser, switchComputer, writeBrowserProfiles } from '../setup/computer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'
import { nameAtFrontOfBar } from '../setup/browser/titans.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const WITHIN_FIFTY_POINTS = -2
const NAME = [
  {
    type: {
      name: 'Name',
      value: 'Ada',
    },
  },
]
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
afterEach(() => {
  agents.endTurns()
  switchComputer({
    titanId: titan.id,
    on: false,
  })
})

const agent = async ({ key }: { key: string }) => {
  const { computer } = await agents.start({ key })

  return computer
}

const open = ({ phone = false }: { phone?: boolean } = {}) => openTitan({
  port: othrys.port(),
  titanId: titan.id,
  ...phone ? {
    viewport: PHONE,
    touch: true,
  } : {},
})

test(
  'the owner watches an agent from its card, stops it there and lets it go on',
  async () => {
    const computer = await agent({ key: 'book' })
    await computer.look()
    await computer.act({ actions: NAME })
    const page = await open()
    const row = page.getByRole(
      'button',
      { name: 'Watch Google Chrome' },
    )
    await expect.poll(() => row.textContent()).toContain('Types in “Name”')
    await row.click()
    const view = page.getByRole(
      'region',
      { name: 'Computer: Task book' },
    )
    const picture = view.getByRole(
      'img',
      { name: 'Google Chrome now' },
    )
    const width = () => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)
    await expect.poll(width).toBeGreaterThan(0)

    await computer.act({ actions: [{ click: { name: 'Confirm booking' } }] })
    await view.getByText('Needs your yes').waitFor()
    await view.getByText('“Confirm booking”').waitFor()

    await view.getByRole(
      'button',
      { name: 'Stop' },
    ).click()
    await view.getByText('You stopped it').waitFor()
    await expect(computer.look()).resolves.toMatchObject({ isError: true })

    await view.getByRole(
      'button',
      { name: 'Let it go on' },
    ).click()
    await view.getByText('Nothing under control now').waitFor()
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
    await picture.waitFor()
  },
)

test(
  'a waiting task says who has the window, and the owner can watch that one from there',
  async () => {
    const first = await agent({ key: 'first' })
    const second = await agent({ key: 'second' })
    await first.look()
    await first.act({ actions: NAME })
    await second.look()
    const waiting = second.act({ actions: NAME })
    const page = await open()
    await page.getByRole(
      'button',
      { name: 'Watch Google Chrome' },
    ).filter({ hasText: 'Waits its turn' })
      .click()
    const view = page.getByRole(
      'region',
      { name: 'Computer: Task second' },
    )
    await view.getByText('Waits for its turn').waitFor()
    await expect.poll(() => view.getByRole('img').count()).toBe(0)
    await view.getByRole(
      'button',
      { name: 'Watch “Task first”' },
    ).click()
    await view.getByRole(
      'img',
      { name: 'Google Chrome now' },
    ).waitFor()
    await view.getByText('“Task first”: Types in “Name”').waitFor()

    await view.getByRole(
      'button',
      { name: 'Task second' },
    ).click()
    await page.getByRole(
      'menuitem',
      { name: 'Task first' },
    ).click()
    await page.getByRole(
      'region',
      { name: 'Computer: Task first' },
    ).waitFor()
    await first.tool({
      name: 'apps',
      args: { select: 1369 },
    })
    await waiting
  },
)

test(
  'Stop beside another task’s picture stops the task in the picture',
  async () => {
    const first = await agent({ key: 'in-picture' })
    const second = await agent({ key: 'beside-it' })
    await first.look()
    await first.act({ actions: NAME })
    await second.look()
    const waiting = second.act({ actions: NAME })
    const page = await open()
    await page.getByRole(
      'button',
      { name: 'Watch Google Chrome' },
    ).filter({ hasText: 'Waits its turn' })
      .click()
    const view = page.getByRole(
      'region',
      { name: 'Computer: Task beside-it' },
    )
    await view.getByRole(
      'button',
      { name: 'Watch “Task in-picture”' },
    ).click()
    await view.getByText('“Task in-picture”: Types in “Name”').waitFor()
    await view.getByRole(
      'button',
      {
        name: 'Stop',
        exact: true,
      },
    ).click()

    await expect(waiting).resolves.toMatchObject({ text: expect.stringContaining('Look again') })
    await expect(first.look()).resolves.toMatchObject({ text: expect.stringContaining('stopped') })
    await expect(second.look()).resolves.toMatchObject({ isError: false })
    await titan.owner({
      args: [
        'computer',
        '--task',
        'in-picture',
        '--do',
        'go-on',
      ],
    })
  },
)

test(
  'what the owner types arrives whole while a picture is missing',
  async () => {
    const computer = await agent({ key: 'whole' })
    await computer.look()
    const page = await open()
    await page.getByRole(
      'button',
      { name: 'Watch Google Chrome' },
    ).click()
    const view = page.getByRole(
      'region',
      { name: 'Computer: Task whole' },
    )
    await view.getByRole(
      'img',
      { name: 'Google Chrome now' },
    ).waitFor()
    await view.getByRole(
      'button',
      { name: 'Take over' },
    ).click()
    const picture = view.getByRole(
      'application',
      { name: 'Google Chrome, yours now' },
    ).locator('img')
    await picture.waitFor()
    const typed = () => driver.hands().map(({ text }) => text)
      .join('')
    await page.keyboard.type('one ')
    await expect.poll(typed).toBe('one ')
    driver.write({ name: 'locked' })
    await view.getByText('The Mac is locked').waitFor()
    await page.keyboard.type('two ')
    await expect.poll(typed).toBe('one two ')
    driver.unlock()
    await picture.waitFor()
    await page.keyboard.type('three')
    await expect.poll(typed).toBe('one two three')
  },
)

test(
  'the keys stay in the message the owner writes, whatever happens to the picture beside it',
  async () => {
    const computer = await agent({ key: 'beside' })
    await computer.look()
    const page = await open()
    await page.getByRole(
      'button',
      { name: 'Watch Google Chrome' },
    ).click()
    const view = page.getByRole(
      'region',
      { name: 'Computer: Task beside' },
    )
    const picture = view.getByRole(
      'application',
      { name: 'Google Chrome, yours now' },
    )
    const message = page.locator('[data-floating-card] .task-chat .composer-text')
    await message.click()
    await page.keyboard.type('Please ')
    await titan.owner({
      args: [
        'computer',
        '--task',
        'beside',
        '--do',
        'take-over',
      ],
    })
    await picture.waitFor()
    await page.keyboard.type('wait ')
    driver.write({ name: 'locked' })
    await view.getByText('The Mac is locked').waitFor()
    driver.clear()
    await picture.locator('img').waitFor()
    await page.keyboard.type('for me')
    await expect.poll(() => message.innerText()).toBe('Please wait for me')
    expect(driver.hands()).toEqual([])
  },
)

test.for([
  {
    name: 'computer',
    phone: false,
  },
  {
    name: 'phone',
    phone: true,
  },
])(
  'on a $name the owner takes the window over, works in the picture and gives it back',
  async ({ phone }) => {
    const computer = await agent({ key: 'mine' })
    await computer.look()
    const page = await open({ phone })
    await page.getByRole(
      'button',
      { name: 'Watch Google Chrome' },
    ).click()
    const view = page.getByRole(
      'region',
      { name: 'Computer: Task mine' },
    )
    await view.getByRole(
      'button',
      { name: 'Take over' },
    ).click()
    const picture = view.getByRole(
      'application',
      { name: 'Google Chrome, yours now' },
    )
    await picture.click()
    await until({
      what: 'the press in the middle of the window',
      check: () => driver.hands().length === 1,
    })
    expect(driver.hands()).toMatchObject([
      {
        name: 'click',
        x: expect.closeTo(
          500,
          WITHIN_FIFTY_POINTS,
        ),
        y: expect.closeTo(
          337,
          WITHIN_FIFTY_POINTS,
        ),
      },
    ])

    if (phone) {
      await view.getByRole(
        'textbox',
        { name: 'Text for the window' },
      ).fill('Ada')
      await view.getByRole(
        'button',
        { name: 'Type it' },
      ).click()
      await view.getByRole(
        'button',
        { name: 'Enter' },
      ).click()
    } else {
      await page.keyboard.type('Ada')
      await page.keyboard.press('Enter')
    }

    const typed = () => driver.hands().filter(({ name }) => name === 'type_text')
      .map(({ text }) => text)
      .join('')
    await until({
      what: 'the text and Enter',
      check: () => typed() === 'Ada' && driver.hands().at(-1)?.key === 'enter',
    })

    await view.getByRole(
      'button',
      { name: 'Give it back' },
    ).click()
    await expect.poll(() => picture.count()).toBe(0)
    await expect(computer.look()).resolves.toMatchObject({ isError: false })
  },
)

test(
  'one switch in Settings sets it up and shows what the Mac still needs',
  async () => {
    await nameAtFrontOfBar({
      titan,
      name: 'Windows',
    })
    switchComputer({
      titanId: titan.id,
      on: false,
    })
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":false}',
    })
    const page = await open()
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/computer/`)
    const settings = page.getByRole(
      'group',
      { name: 'Computer use' },
    )
    await settings.getByRole(
      'switch',
      { name: 'Windows' },
    ).click()
    await settings.getByText('Waiting on the Mac').waitFor()
    driver.write({
      name: 'permissions.json',
      text: '{"accessibility":true,"screen_recording":true}',
    })
    await expect.poll(() => settings.getByText('Ready').count()).toBe(3)

    const fromTerminal = ({ flag }: { flag: string }) => titan.owner({
      args: [
        'computer',
        flag,
      ],
    })
    await fromTerminal({ flag: '--off' })
    await expect.poll(() => settings.getByText('Ready').count()).toBe(0)
    await page.reload()
    await settings.getByRole(
      'switch',
      { name: 'Windows' },
    ).waitFor()
    await fromTerminal({ flag: '--on' })
    await expect.poll(() => settings.getByText('Ready').count()).toBe(3)
    await expect(agent({ key: 'later' }).then(({ look }) => look())).resolves.toMatchObject({ isError: false })
  },
)

test(
  'the owner chooses in Settings which profile of a browser agents use',
  async () => {
    writeBrowserProfiles({
      browser: 'Google/Chrome',
      profiles: {
        Default: { name: 'Home' },
        'Profile 1': { name: 'Work' },
      },
    })
    writeBrowserProfiles({
      browser: 'Vivaldi',
      profiles: { Default: { name: 'Only one' } },
    })

    try {
      const page = await open()
      await page.goto(`http://127.0.0.1:${othrys.port()}/settings/computer/`)
      const only = page.getByRole(
        'combobox',
        { name: 'Profile of Vivaldi' },
      )
      await expect.poll(() => only.textContent()).toContain('Only one')
      expect(await only.isDisabled()).toBe(true)

      const choice = page.getByRole(
        'combobox',
        { name: 'Profile of Google Chrome' },
      )
      await expect.poll(() => choice.textContent()).toContain('Choose')
      await choice.click()
      await page.getByRole(
        'option',
        { name: 'Work' },
      ).click()
      await expect.poll(() => choice.textContent()).toContain('Work')
      await until({
        what: 'the choice to be saved',
        check: async () => {
          const { agentProfiles } = await titan.owner({ args: ['computer'] })

          return (agentProfiles as Record<string, string>)['Google Chrome'] === 'Profile 1'
        },
      })
    } finally {
      removeBrowser({ browser: 'Google/Chrome' })
      removeBrowser({ browser: 'Vivaldi' })
    }
  },
)
