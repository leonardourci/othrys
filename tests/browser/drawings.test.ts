import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { fakeLavish } from '../setup/lavish.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const COMPUTER = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}
const PRESS = 'What is waiting for me?'

async function taskWithDrawing({ body }: { body: string }) {
  fakeLavish()
  const titan = await othrys.titan()
  await titan.startTask({ key: 'limits' })
  const { id } = await titan.task({ key: 'limits' })
  const file = join(
    mkdtempSync(join(
      tmpdir(),
      'pages-',
    )),
    'limits.html',
  )

  const show = async ({ body }: { body: string }) => {
    writeFileSync(
      file,
      `<!doctype html><title>Limits of an account</title>${body}`,
    )
    await titan.owner({
      args: [
        'drawing',
        '--task',
        'limits',
        '--page',
        file,
      ],
    })
  }

  await show({ body })
  othrys.claude.plan({
    titan: titan.id,
    text: PRESS,
    reply: `One choice: [@Task limits](othrys-task:${id})`,
  })
  await titan.chat({ text: PRESS })

  return {
    titan,
    id,
    show,
  }
}

const pressInChat = async ({
  page,
  id,
}: {
  page: Page
  id: string
}) => page.locator(`[data-titan-workspace][data-active=true] .titan-chat [data-task-ref="${id}"]`).last()
  .click()

const openDrawing = ({ page }: { page: Page }) => {
  const view = page.getByRole(
    'region',
    { name: 'Drawing Limits of an account' },
  )

  return {
    view,
    inside: view.locator('iframe').contentFrame(),
  }
}

test.for([
  {
    name: 'computer',
    viewport: COMPUTER,
    touch: false,
  },
  {
    name: 'phone',
    viewport: PHONE,
    touch: true,
  },
])(
  '$name: one press on a task in Titan’s message opens the task with its drawing already open, also when the task is finished',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<h1>A, B or C</h1>' })
    const open = () => openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    const page = await open()
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = openDrawing({ page })
    await inside.getByRole(
      'heading',
      { name: 'A, B or C' },
    ).waitFor()
    const card = page.locator(`[data-floating-card="${id}"]`)
    const reply = card.getByRole(
      'textbox',
      { name: 'Message worker' },
    )

    if (touch) {
      expect(await reply.isVisible()).toBe(false)
      await view.getByRole(
        'button',
        { name: 'Chat' },
      ).click()
    }

    await reply.waitFor()

    if (touch) {
      await card.getByRole(
        'button',
        { name: 'Close chat' },
      ).click()
    }

    await view.getByRole(
      'button',
      { name: 'Close drawing' },
    ).click()
    await card.getByRole(
      'button',
      { name: 'Open drawing Limits of an account' },
    ).waitFor()

    await titan.owner({
      args: [
        'outcome',
        'limits',
        'done',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'hide',
        'limits',
      ],
    })
    const later = await open()
    await pressInChat({
      page: later,
      id,
    })
    await openDrawing({ page: later }).inside.getByRole(
      'heading',
      { name: 'A, B or C' },
    ).waitFor()
  },
)

test(
  'a new version takes the place of the open drawing where the owner had scrolled to, and the older one can be opened again',
  async () => {
    const tall = ({ title }: { title: string }) => `<h1>${title}</h1><div style="height: 3000px"></div>`
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body: tall({ title: 'First' }) })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = openDrawing({ page })
    const place = () => inside.locator('body').evaluate(() => scrollY)
    await inside.getByText('First').waitFor()
    await inside.locator('body').evaluate(() => scrollTo(
      0,
      700,
    ))
    await expect.poll(place).toBe(700)

    await show({ body: tall({ title: 'Second' }) })
    await inside.getByText('Second').waitFor()
    await expect.poll(place).toBe(700)

    await view.getByRole(
      'button',
      { name: 'Version 2' },
    ).click()
    await page.getByRole(
      'menuitem',
      { name: 'Version 1' },
    ).click()
    await inside.getByText('First').waitFor()
    await view.getByRole(
      'button',
      { name: 'Show version 2' },
    ).click()
    await inside.getByText('Second').waitFor()
  },
)

test(
  'a drawing cannot read Othrys around it, ask its server or leave for another site',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({
      body: `<p>Tries</p><script>
        const say = text => document.body.append(Object.assign(document.createElement('p'), { textContent: text }))
        try { say('read ' + parent.document.title) } catch { say('Othrys stayed closed') }
        fetch('/health').then(() => say('the server answered'), () => say('the server stayed closed'))
      </script>`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    const { inside } = openDrawing({ page })
    await inside.getByText('Othrys stayed closed').waitFor()
    await inside.getByText('the server stayed closed').waitFor()

    await inside.locator('body').evaluate(
      (
        _,
        elsewhere,
      ) => {
        location.href = elsewhere
      },
      `http://localhost:${othrys.port()}/`,
    )
    await expect.poll(() => page.frames().some(frame => frame.url().startsWith('chrome-error:'))).toBe(true)
    expect(new URL(page.url()).pathname).toBe(`/titan/${titan.id}/`)
  },
)
