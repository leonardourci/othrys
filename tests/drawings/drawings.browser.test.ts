// Runs for: apps/server/tasks, apps/server/drawings, apps/server/chat, apps/server/connection, apps/web/src/app, apps/web/src/drawings, apps/web/src/chat, apps/web/src/tasks
// Holds: a page shown again becomes the next version of a drawing and every version keeps its address, an address opens one version and never holds the token, one press on a task in Titan's message opens it with its drawing on a computer and a phone while the drawing is news, the Othrys header stays above an open drawing and keeps taking presses, nothing around an open drawing takes a press and the cards it covers stay open, notes on a drawing go with one Send and wake its worker, a drawing cannot reach Othrys, a mark shows only while its place is on screen and a press on its comment's top line, never on its text, microphone or cross, brings that place back, a choice in a page is a comment on its question that a newer pick replaces and only the owner sends, the composer shortcut in a drawing goes to its task, the Light / Dark switch and not the computer decides how an ordinary page looks, a version made for one width or look turns the other button off and says why, Start over loads the page fresh and keeps unsent comments and what the bar was set to, the bar counts what looks broken by fixed rules and only what the owner ticks is sent, and the worker hears only of a page that opens empty.
import { globSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { FrameLocator, Page } from 'playwright-core'
import { editSettings } from '../setup/settings-file.ts'
import { readSettings } from '#settings/store.ts'
import { othrysHome } from '#store/storage.ts'
import { loadTitan } from '#store/store.ts'
import { readDrafts } from '#chat/drafts/files.ts'
import { drawingPageFiles } from '../setup/drawing-page.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { commentReply } from '#web-chat/chat.ts'
import { appendRecords } from '../setup/transcripts.ts'
import { nextFrames, openShadows, openTitan, pressableAround, pressInFrame, takesPresses } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(() => othrys.restart())

const COMPUTER = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}
const ROOM_FOR_TWO_CARDS = {
  width: 1900,
  height: 900,
}
const ROWS_FILL_THE_WINDOW = 3000
const NARROW_TITAN = {
  titanWidth: 400,
  rowsWidth: 400,
}
const PRESS = 'What is waiting for me?'

async function taskWithDrawing({
  body,
  harness = 'claude',
}: {
  body: string
  harness?: 'claude' | 'codex'
}) {
  const titan = await othrys.titan()
  const {
    worker,
    folder: taskFolder,
  } = await titan.startTask({
    key: 'limits',
    harness,
  })
  const { id } = await titan.task({ key: 'limits' })
  const folder = mkdtempSync(join(
    tmpdir(),
    'pages-',
  ))

  const show = async ({
    body,
    afterNotes,
    page = 'limits.html',
    madeFor = [],
  }: {
    body: string
    afterNotes?: string
    page?: string
    madeFor?: string[]
  }) => {
    const file = join(
      folder,
      page,
    )
    writeFileSync(
      file,
      `<!doctype html><title>Limits of an account</title>${body}`,
    )

    return titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        file,
        ...(afterNotes ? [
          '--after-notes',
          afterNotes,
        ] : []),
        ...madeFor,
      ],
    })
  }

  await show({ body })
  othrys.claude.plan({
    titan: titan.id,
    text: PRESS,
    reply: `One choice: [@Task limits](othrys-task:${id})`,
  })
  const titanSession = await titan.chat({ text: PRESS })

  return {
    titan,
    id,
    show,
    worker,
    titanSession,
    taskFolder,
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

// The page inside takes its mode from a message, a moment after the control outside shows it.
const pageIsIn = ({
  inside,
  mode,
}: {
  inside: FrameLocator
  mode: 'Play' | 'Comment'
}) => expect.poll(() => inside.locator('html').evaluate(root => root.style.cursor))
  .toBe(mode === 'Comment' ? 'crosshair' : '')

const drawingOf = ({ page }: { page: Page }) => {
  const view = page.getByRole(
    'region',
    { name: 'Drawing Limits of an account' },
  )

  return {
    view,
    inside: view.locator('iframe[aria-label]').contentFrame(),
  }
}

const drawingTakesPresses = ({ inside }: { inside: FrameLocator }) => takesPresses({
  target: inside.locator('html'),
  position: {
    x: 1,
    y: 1,
  },
})

const openDrawing = async ({ page }: { page: Page }) => {
  const drawing = drawingOf({ page })
  await drawingTakesPresses(drawing)

  return drawing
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
  '$name: one press on a task in Titan’s message opens the task with its new drawing already open',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<h1>A, B or C</h1>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    await inside.getByRole(
      'heading',
      { name: 'A, B or C' },
    ).waitFor()
    const navigation = page.locator('header[aria-label="Othrys navigation"]')
    const pictures = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      pictures,
      { recursive: true },
    )

    for (const theme of [
      'light',
      'dark',
    ] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await view.getByRole(
        'radio',
        {
          name: theme === 'light' ? 'Light' : 'Dark',
          exact: true,
        },
      ).click()
      await page.screenshot({
        path: join(
          pictures,
          `drawing-header-${touch ? 'phone' : 'computer'}-${theme}.png`,
        ),
      })
    }

    await takesPresses({
      target: navigation.getByRole(
        'button',
        {
          name: 'Settings',
          exact: true,
        },
      ),
    })
    const headerBounds = await navigation.boundingBox()
    const drawingBounds = await view.boundingBox()
    expect(drawingBounds!.y).toBeGreaterThanOrEqual(headerBounds!.y + headerBounds!.height)
    expect(drawingBounds!.y + drawingBounds!.height).toBeLessThanOrEqual(viewport.height)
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

    await navigation.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Close Settings',
        exact: true,
      },
    ).click()
    await inside.getByRole(
      'heading',
      { name: 'A, B or C' },
    ).waitFor()
    await takesPresses({
      target: navigation.getByRole(
        'button',
        {
          name: 'Settings',
          exact: true,
        },
      ),
    })

    await view.getByRole(
      'button',
      { name: 'Close drawing' },
    ).click()
    await card.getByRole(
      'button',
      { name: 'Open drawing Limits of an account' },
    ).waitFor()
  },
)

const newTask = async ({
  titan,
  title,
}: {
  titan: Titan
  title: string
}): Promise<string> => {
  const key = title.toLowerCase().replaceAll(
    ' ',
    '-',
  )
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      key,
      '--title',
      title,
    ],
  })

  return (await titan.task({ key })).id
}

const floatingCard = ({
  page,
  id,
}: {
  page: Page
  id: string
}) => page.locator(`[data-floating-card="${id}"]`)

const openFromRow = async ({
  page,
  title,
  id,
}: {
  page: Page
  title: string
  id: string
}) => {
  await page.locator('[data-titan-workspace][data-active=true] [data-column] .card').filter({ hasText: title })
    .click()
  await floatingCard({
    page,
    id,
  }).waitFor()
}

test.for([
  {
    name: 'computer',
    viewport: ROOM_FOR_TWO_CARDS,
    touch: false,
  },
  {
    name: 'phone',
    viewport: PHONE,
    touch: true,
  },
])(
  '$name: nothing around an open drawing takes a press, and the task open in another Titan is there again afterwards',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<h1>A, B or C</h1>' })
    const other = await othrys.titan()

    for (const { owner } of [
      titan,
      other,
    ]) {
      await owner({
        args: [
          'view',
          'set',
          '--json',
          JSON.stringify(NARROW_TITAN),
        ],
      })
    }

    const shelf = await newTask({
      titan: other,
      title: 'Sort the shelf',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: other.id,
      viewport,
      touch,
    })
    await openFromRow({
      page,
      title: 'Sort the shelf',
      id: shelf,
    })
    const otherCard = floatingCard({
      page,
      id: shelf,
    })
    const goTo = ({ titanId }: { titanId: string }) => page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titanId}/`)

    await goTo({ titanId: titan.id })
    await pressInChat({
      page,
      id,
    })
    const { view } = await openDrawing({ page })
    expect(await pressableAround({
      page,
      id,
    })).toEqual([])

    if (touch) {
      await view.getByRole(
        'button',
        { name: 'Chat' },
      ).click()
    }

    await floatingCard({
      page,
      id,
    }).getByRole(
      'textbox',
      { name: 'Message worker' },
    )
      .click()

    if (touch) {
      await floatingCard({
        page,
        id,
      }).getByRole(
        'button',
        { name: 'Close chat' },
      )
        .click()
    }

    await view.getByRole(
      'button',
      { name: 'Close drawing' },
    ).click()

    if (touch) {
      await goTo({ titanId: other.id })
    }

    await otherCard.waitFor()
  },
)

test(
  'a drawing opened in another Titan takes the place of the open one, and Escape leaves both cards open',
  async () => {
    const first = await taskWithDrawing({ body: '<h1>First</h1>' })
    const second = await taskWithDrawing({ body: '<h1>Second</h1>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: second.titan.id,
      viewport: COMPUTER,
    })
    await pressInChat({
      page,
      id: second.id,
    })
    const drawingIn = ({ id }: { id: string }) => floatingCard({
      page,
      id,
    }).getByRole(
      'region',
      { name: 'Drawing Limits of an account' },
    )
    await drawingIn(second).waitFor()

    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/titans/`)
    await floatingCard({
      page,
      id: second.id,
    }).waitFor({ state: 'attached' })
    await page.getByRole(
      'region',
      {
        name: othrys.home().titans.find(({ id }) => id === first.titan.id)!.name,
        exact: true,
      },
    ).getByRole(
      'button',
      { name: /^Documents/ },
    )
      .click()
    await page.getByRole('dialog').getByRole(
      'button',
      { name: 'Limits of an account' },
    )
      .click()
    await drawingIn(first).waitFor()
    await drawingIn(second).waitFor({ state: 'detached' })

    await page.keyboard.press('Escape')
    await drawingIn(first).waitFor({ state: 'detached' })

    for (const { id } of [
      first,
      second,
    ]) {
      expect(await floatingCard({
        page,
        id,
      }).isVisible()).toBe(true)
    }
  },
)

test(
  'a task opened from the chat of a drawing closes the drawing and is the one Escape closes',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<h1>A, B or C</h1>' })
    const lamp = await newTask({
      titan,
      title: 'Fix the lamp',
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ rowsWidth: ROWS_FILL_THE_WINDOW }),
      ],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'limits',
        '--harness',
        'claude',
        '--text',
        `After [@Fix the lamp](othrys-task:${lamp})`,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: ROOM_FOR_TWO_CARDS,
    })
    await pressInChat({
      page,
      id,
    })
    await floatingCard({
      page,
      id,
    }).getByRole(
      'button',
      { name: 'Open drawing Limits of an account' },
    )
      .click()
    const { view } = await openDrawing({ page })
    const dialogHasFocus = () => floatingCard({
      page,
      id,
    }).evaluate(card => card === document.activeElement)
    await expect.poll(dialogHasFocus).toBe(true)
    await floatingCard({
      page,
      id,
    }).locator(`.task-chat [data-task-ref="${lamp}"]`)
      .click()
    const opened = floatingCard({
      page,
      id: lamp,
    })
    const openedHasFocus = () => opened.evaluate(card => card.contains(document.activeElement))
    await expect.poll(openedHasFocus).toBe(true)
    expect(await view.count()).toBe(0)
    await page.keyboard.press('Escape')
    await opened.waitFor({ state: 'detached' })

    await floatingCard({
      page,
      id,
    }).getByRole(
      'textbox',
      { name: 'Message worker' },
    )
      .click()
    await nextFrames({
      page,
      count: 2,
    })
    expect(await view.count()).toBe(0)
  },
)

test(
  'a drawing opens by itself only while it is news: not after a look or an answer, again for a new version, also of a finished task, and for a question',
  async () => {
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body: '<h1>First</h1>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const {
      view,
      inside,
    } = drawingOf({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    const tile = card.getByRole(
      'button',
      { name: 'Open drawing Limits of an account' },
    )
    const press = () => pressInChat({
      page,
      id,
    })

    const closeCard = async () => {
      await card.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
      await card.waitFor({ state: 'detached' })
    }

    const opensAsBefore = async () => {
      await press()
      await tile.waitFor()
      expect(await view.count()).toBe(0)
      await closeCard()
    }

    const opensWithDrawing = async ({ title }: { title: string }) => {
      await press()
      await inside.getByText(title).waitFor()
      await view.getByRole(
        'button',
        { name: 'Close drawing' },
      ).click()
      await closeCard()
    }

    await opensWithDrawing({ title: 'First' })
    await opensAsBefore()

    await show({ body: '<h1>Second</h1>' })
    await titan.owner({
      args: [
        'task',
        'send',
        'limits',
        '--text',
        'Take the second',
        '--harness',
        'claude',
      ],
    })
    await opensAsBefore()

    await titan.owner({
      args: [
        'send',
        '--task',
        'limits',
        '--to-owner',
        '--text',
        'The second in blue?',
      ],
    })
    await opensWithDrawing({ title: 'Second' })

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
    await show({ body: '<h1>Third</h1>' })
    await page.reload()
    await opensWithDrawing({ title: 'Third' })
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
    } = await openDrawing({ page })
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
  'Escape in Settings leaves the drawing behind it open',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<h1>Still here</h1>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    const { inside } = await openDrawing({ page })
    await inside.getByText('Still here').waitFor()
    await page.keyboard.press('ControlOrMeta+,')
    const back = page.getByRole(
      'button',
      { name: 'Close Settings' },
    )
    await back.waitFor()
    await page.keyboard.press('Escape')
    await back.click()
    await inside.getByText('Still here').waitFor()
  },
)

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
  '$name: marked places wait for one Send, which answers Titan’s question and reaches the worker, a new version waits for them, and a sent note leads back to its place',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
      show,
      worker,
      titanSession,
    } = await taskWithDrawing({ body: '<h1>First</h1><button>Pick A</button><p>Then B</p>' })
    await titan.owner({
      args: [
        'send',
        '--task',
        'limits',
        '--to-owner',
        '--text',
        'A or B?',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    await inside.getByText('First').waitFor()
    await view.getByRole(
      'radio',
      { name: 'Comment' },
    ).click()

    const note = async ({
      place,
      words,
    }: {
      place: string
      words: string
    }) => {
      await inside.getByText(place).click()
      const field = card.locator('.comment-card').filter({ hasText: place })
        .locator('.composer-text')
      await field.fill(words)

      if (touch) {
        await card.getByRole(
          'button',
          { name: 'Close chat' },
        ).click()
      } else {
        await field.press('ControlOrMeta+Enter')
        await expect.poll(() => card.locator('.composer .composer-text')
          .evaluate(composer => composer === document.activeElement)).toBe(true)
      }
    }

    await note({
      place: 'Pick A',
      words: 'This one',
    })
    await note({
      place: 'Then B',
      words: 'Not this',
    })

    await show({ body: '<h1>Second</h1>' })
    await view.getByText('Version 2 is here.').waitFor()
    await inside.getByText('First').waitFor()

    if (touch) {
      await view.getByRole(
        'button',
        { name: 'Chat' },
      ).click()
    }

    await card.getByRole(
      'button',
      { name: 'Send to worker and Titan' },
    ).click()
    await inside.getByText('Second').waitFor()
    await card.getByText(
      'Limits of an account, version 1',
      { exact: true },
    ).waitFor()
    await card.getByRole(
      'button',
      { name: 'Show Pick A in the drawing' },
    ).click()
    await view.getByText('You are looking at version 1.').waitFor()
    await inside.getByText('First').waitFor()
    await until({
      what: 'the worker to receive both notes',
      check: () => worker.received.some(text => text.includes('This one') && text.includes('Not this')
        && text.includes('Comments on your drawing "Limits of an account", version 1')),
    })
    await until({
      what: 'the question to be answered',
      check: () => !loadTitan({ titanId: titan.id }).state.cards[id]?.needsYou,
    })
    await until({
      what: 'Titan to be woken with the owner’s words',
      check: () => titanSession.received
        .some(text => text.includes('on "Pick A" in the drawing Limits of an account, version 1: This one')),
    })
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
    const { inside } = await openDrawing({ page })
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

test(
  'the worker hears only that a page opens empty, never what looks broken in it, and the drawing is shown all the same',
  async () => {
    const { titan } = await taskWithDrawing({ body: '<p>Fits</p>' })
    const folder = mkdtempSync(join(
      tmpdir(),
      'shell-',
    ))
    const shell = globSync(join(
      process.env.PLAYWRIGHT_BROWSERS_PATH!,
      'chromium_headless_shell-*',
      '*',
      'chrome-headless-shell',
    )).at(-1)
    writeFileSync(
      join(
        folder,
        'chrome-headless-shell',
      ),
      `#!/bin/sh\nexec "${shell}" --no-sandbox "$@"\n`,
      { mode: 0o755 },
    )
    vi.stubEnv(
      'PATH',
      `${folder}:${process.env.PATH}`,
    )
    const page = join(
      folder,
      'page.html',
    )

    const show = ({ body }: { body: string }) => {
      writeFileSync(
        page,
        `<!doctype html><title>Page</title><style>body { background: #17130a }</style>${body}`,
      )

      return titan.owner({
        args: [
          'drawing',
          '--task',
          'limits',
          '--page',
          page,
        ],
      })
    }

    const broken = await show({ body: '<div style="width: 1600px">Resets on Monday</div><div id="app"></div><script>app.style.height = 0</script>' })
    expect(Object.keys(broken).sort()).toEqual([
      'address',
      'drawing',
      'help',
      'task',
      'version',
    ])
    const drawnLate = await show({ body: '<div id="app"></div><script>setTimeout(() => { app.textContent = "Here" }, 1000)</script>' })
    expect(drawnLate).not.toHaveProperty('showsNothing')
    const empty = await show({ body: '<div id="app"></div><script>drawPage()</script>' })
    expect(empty.showsNothing).toBe(true)
    expect(empty.version).toBe(3)
  },
)

const LOOKS_BROKEN = `
  <style>body { margin: 20px }</style>
  <div style="position: relative; height: 60px"><button id="save">Save the plan</button><div style="position: absolute; inset: 0; background: #a33">Upgrade is ready</div></div>
  <p style="width: 120px; white-space: nowrap; overflow: hidden">This sentence is cut at its edge</p>
  <div style="position: relative; height: 40px"><span style="position: absolute">First label</span><span style="position: absolute; left: 10px; top: 3px">Second label</span></div>
  <div style="height: 1500px"></div>
  <pre>Resets on Monday and on each day after a week without work</pre>`

const ON_PURPOSE = `
  <style>body { margin: 20px } .strip { display: flex; width: 300px; overflow: hidden } .strip div { flex: 0 0 200px }</style>
  <h1>All is well</h1>
  <p style="width: 120px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">This sentence ends in dots</p>
  <div style="overflow-x: auto"><div style="width: 1400px">A wide table that scrolls</div></div>
  <div class="strip"><div>The first slide</div><div>The second slide has many words</div><div>The third slide</div></div>
  <div style="position: relative; height: 90px"><button>Open the menu</button><div style="position: absolute; inset: 0; background: #fff; box-shadow: 0 2px 9px #0005">A window over it</div></div>
  <span style="position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap">For a screen reader</span>
  <h2 style="position: relative">Plan<span style="position: absolute; left: 0; opacity: .15">01</span></h2>
  <label style="position: relative; display: block; height: 24px"><input type="checkbox" style="position: absolute; width: 40px; height: 20px"><span style="position: absolute; width: 40px; height: 20px; background: #393"></span></label>
  <div style="height: 80px; overflow: auto"><div style="position: sticky; top: 0; height: 30px; background: #fff">Name</div><p>One <button>Open</button></p><p>Two <button>Open</button></p><p>Three <button>Open</button></p></div>
  <div style="position: fixed; left: 10px; top: 60px; width: 300px; height: 200px; background: #fff; box-shadow: 0 2px 9px #0005">A dialog</div>
  <div style="position: fixed; top: 0; left: 120%; width: 300px">A drawer that waits</div>
  <div style="height: 1500px"></div><p style="margin-bottom: 90px">The last words</p>
  <div style="position: fixed; bottom: 0; left: 0; right: 0; height: 60px; background: #222">A bar at the bottom</div>`

const whenChecked = async ({
  page,
  open,
}: {
  page: Page
  open(): Promise<void>
}) => {
  const check = page.locator('[data-drawing-check]')
  const starts = check.waitFor({ state: 'attached' })
  await open()
  await starts
  await check.waitFor({ state: 'detached' })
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
  '$name: the bar counts what looks broken, a press shows its place, and only what the owner ticks goes with Send',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
      worker,
    } = await taskWithDrawing({ body: LOOKS_BROKEN })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    await whenChecked({
      page,
      open: () => pressInChat({
        page,
        id,
      }),
    })
    const {
      view,
      inside,
    } = drawingOf({ page })
    const count = view.getByRole(
      'button',
      { name: '4 things look broken' },
    )
    await count.click()
    const list = page.getByRole(
      'dialog',
      { name: '4 things look broken' },
    )
    expect((await list.getByRole('listitem').locator('button:not([role=checkbox])')
      .allInnerTexts()).map(text => text.replace(
      /\s+/g,
      ' ',
    )).sort()).toEqual([
      '“First label” and “Second label” lie on top of each other Computer, 1200 px · Phone, 390 px',
      '“Resets on Monday and on each day after a week without work” is wider than the screen Phone, 390 px',
      '“Save the plan” is covered by “Upgrade is ready” Computer, 1200 px · Phone, 390 px',
      '“This sentence is cut at its edge” is cut off Computer, 1200 px · Phone, 390 px',
    ])

    const isOnScreen = async ({ words }: { words: string }) => {
      const box = await inside.getByText(words).boundingBox()
      const page = await view.locator('iframe[aria-label]').boundingBox()

      return box!.y >= page!.y && box!.y + box!.height <= page!.y + page!.height
    }

    expect(await isOnScreen({ words: 'Resets on Monday' })).toBe(false)
    await list.getByText('is wider than the screen').click()
    await expect.poll(() => isOnScreen({ words: 'Resets on Monday' })).toBe(true)
    expect(await view.getByRole(
      'radio',
      { name: 'Phone' },
    ).getAttribute('aria-checked')).toBe('true')

    if (touch) {
      await list.waitFor({ state: 'hidden' })
      await count.click()
    }

    const tick = ({ text }: { text: string }) => list.getByRole(
      'checkbox',
      { name: text },
    )
    await tick({ text: 'is cut off' }).click()
    await tick({ text: 'is covered by' }).click()
    await tick({ text: 'is cut off' }).click()
    await expect.poll(() => tick({ text: 'is cut off' }).getAttribute('aria-checked')).toBe('false')
    expect(await tick({ text: 'is covered by' }).getAttribute('aria-checked')).toBe('true')
    expect(worker.received.join('\n')).not.toContain('Save the plan')

    if (touch) {
      await page.keyboard.press('Escape')
      await view.getByRole(
        'button',
        { name: 'Chat' },
      ).click()
    }

    await page.locator(`[data-floating-card="${id}"]`).getByRole(
      'button',
      { name: /^Send/ },
    )
      .click()
    const sent = await until({
      what: 'the worker to receive the ticked warning',
      check: () => worker.received.find(text => text.includes('“Save the plan” is covered by “Upgrade is ready”')),
    })
    expect(sent).toContain('Comments on your drawing "Limits of an account", version 1')
    expect(sent).toContain('Computer, 1200 px · Phone, 390 px')
    expect(worker.received.join('\n')).not.toMatch(/cut off|wider than|on top of each other/)
  },
)

test(
  'what a page does on purpose is no warning, and a version made for one width counts only what is broken there',
  async () => {
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body: ON_PURPOSE })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
    })
    await whenChecked({
      page,
      open: () => pressInChat({
        page,
        id,
      }),
    })
    const { view } = drawingOf({ page })
    const count = view.getByRole(
      'button',
      { name: /look(s)? broken$/ },
    )
    expect(await count.count()).toBe(0)

    await whenChecked({
      page,
      open: async () => {
        await show({ body: LOOKS_BROKEN })
      },
    })
    await count.waitFor()
    expect(await count.getAttribute('aria-label')).toBe('4 things look broken')

    await show({
      body: LOOKS_BROKEN,
      madeFor: [
        '--only-on',
        'computer',
      ],
    })
    await expect.poll(() => count.getAttribute('aria-label')).toBe('3 things look broken')
  },
)

test(
  'the copy that is looked at leaves the keyboard where the owner types, and a warning whose place is gone says so without loading the page fresh',
  async () => {
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body: '<p>First</p>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const composer = page.locator(`[data-floating-card="${id}"] .composer .composer-text`)
    await composer.click()
    await page.keyboard.type('Before')
    await whenChecked({
      page,
      open: async () => {
        await show({
          body: `<input aria-label="Name"><button onclick="document.querySelector('pre').remove()">Forget</button>
            <pre>Resets on Monday and on each day after a week without work</pre>
            <script>const isTheCopy = innerWidth === 1200; if (isTheCopy) addEventListener('load', () => document.querySelector('input').focus())</script>`,
        })
      },
    })
    await page.keyboard.type(' and after')
    await expect.poll(() => composer.innerText()).toBe('Before and after')

    const name = inside.getByRole('textbox')
    await name.fill('Ada')
    await inside.getByRole(
      'button',
      { name: 'Forget' },
    ).click()
    await view.getByRole(
      'button',
      { name: '1 thing looks broken' },
    ).click()
    await page.getByText('is wider than the screen').click()
    await page.getByText('This part of the drawing did not open again').waitFor()
    expect(await name.inputValue()).toBe('Ada')
  },
)

test(
  'packed styles, fonts, responsive images, media and a cyclic local module graph run in the locked page',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<p>Before</p>' })
    const { page: file } = drawingPageFiles()
    await titan.owner({
      args: [
        'drawing',
        '--task',
        'limits',
        '--page',
        file,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
    })
    await pressInChat({
      page,
      id,
    })
    const inside = page.locator(`[data-floating-card="${id}"] iframe[aria-label]`).contentFrame()
    await inside.getByText('classic ran').waitFor()
    await inside.getByText('module 42').waitFor()
    const paint = inside.getByText('Painted')
    expect(await paint.evaluate(element => getComputedStyle(element).color)).toBe('rgb(12, 34, 56)')
    expect(await paint.evaluate(async () => {
      await document.fonts.ready

      return [...document.fonts].some(face => face.family === 'PageFace' && face.status === 'loaded')
    })).toBe(true)
    await inside.locator('#instances').getByText(
      '3',
      { exact: true },
    )
      .waitFor()
    await expect.poll(() => inside.getByAltText('Responsive only').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
    expect(await inside.getByAltText('Identical candidates').evaluate(async element => {
      const image = element as HTMLImageElement
      await image.decode()

      return image.currentSrc
    })).toMatch(/^data:image\/png;/)
    expect(await inside.getByText(
      'Origin',
      { exact: true },
    ).evaluate(element => getComputedStyle(element).backgroundImage)).not.toContain('data:')
    expect(await inside.getByAltText('Packed image').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
    expect(await inside.locator('audio').getAttribute('src')).toMatch(/^data:audio\/wav;name=[a-f0-9]+;base64,/)
  },
)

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
  '$name: a mark leaves with its place, and a press on its comment, unsent or sent, brings back the page as it was',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
      worker,
    } = await taskWithDrawing({
      body: `<button id="schedules" data-line="Runs at noon">Schedules</button><button id="hypnos" data-line="Away since noon">Hypnos</button> <a href="mailto:nobody@example.test" onclick="event.preventDefault()">Write to us</a>
<main></main><button id="new" onclick="document.querySelector('dialog').showModal()">New schedule</button>
<dialog><h2>A schedule</h2><label>Name <input id="name"></label><p>Every day</p><button onclick="this.closest('dialog').close()">Cancel</button></dialog>
<script>for (const tab of document.querySelectorAll('[data-line]')) tab.onclick = () => {
  document.querySelector('main').innerHTML = '<h1>' + tab.textContent + '</h1><p>' + tab.dataset.line + '</p>'
}</script>`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: openShadows,
      viewport,
      touch,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    const marks = () => inside.locator('[popover=manual] b').allTextContents()

    const press = ({ name }: { name: string }) => inside.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    ).click()

    const switchTo = async ({ mode }: { mode: 'Play' | 'Comment' }) => {
      const choice = view.getByRole(
        'radio',
        { name: mode },
      )

      if (touch) {
        await choice.click()
      } else {
        await page.keyboard.press('Alt+KeyC')
      }

      await expect.poll(() => choice.getAttribute('aria-checked')).toBe('true')
      await pageIsIn({
        inside,
        mode,
      })
    }

    const openChat = async () => {
      if (touch) {
        await view.getByRole(
          'button',
          {
            name: 'Chat',
            exact: true,
          },
        ).click()
      }
    }

    const comment = async ({
      place,
      words,
    }: {
      place: string
      words: string
    }) => {
      await switchTo({ mode: 'Comment' })
      await inside.getByText(place).click()
      await card.locator('.comment-card').filter({ hasText: place })
        .locator('.composer-text')
        .fill(words)

      if (touch) {
        await card.getByRole(
          'button',
          { name: 'Close chat' },
        ).click()
      }

      await switchTo({ mode: 'Play' })
    }

    const pressTopLine = async ({
      number,
      place,
      press,
    }: {
      number: number
      place: string
      press: 'number' | 'words' | 'keyboard'
    }) => {
      await openChat()
      const topLine = card.locator(`[data-comment-number="${number}"]`)
        .getByRole(
          'button',
          { name: /^Show .+ in the drawing$/ },
        )

      if (press === 'keyboard') {
        await topLine.press('Enter')
      } else {
        await topLine.getByText(press === 'number' ? String(number) : place).click()
      }
    }

    await inside.getByText('Write to us').click()
    await press({ name: 'Schedules' })
    await comment({
      place: 'Runs at noon',
      words: 'Later',
    })
    await expect.poll(marks).toEqual(['1'])
    await press({ name: 'Hypnos' })
    await inside.getByText('Away since noon').waitFor()
    await expect.poll(marks).toEqual([])

    await press({ name: 'New schedule' })
    await inside.getByLabel('Name').fill('Daily')
    await comment({
      place: 'Every day',
      words: 'Also weekly',
    })
    await expect.poll(marks).toEqual(['2'])
    await press({ name: 'Cancel' })
    await expect.poll(marks).toEqual([])

    await pressTopLine({
      number: 1,
      place: 'Runs at noon',
      press: 'number',
    })
    await inside.getByText('Runs at noon').waitFor()
    await expect.poll(marks).toEqual(['1'])
    await pressTopLine({
      number: 2,
      place: 'Every day',
      press: 'words',
    })
    await inside.getByText('Every day').waitFor()
    await expect.poll(marks).toEqual(['2'])
    await pressTopLine({
      number: 1,
      place: 'Runs at noon',
      press: 'keyboard',
    })
    await inside.getByText('Runs at noon').waitFor()
    await pressTopLine({
      number: 2,
      place: 'Every day',
      press: 'words',
    })
    await inside.getByText('Every day').waitFor()
    await expect.poll(() => inside.getByLabel('Name').inputValue()).toBe('Daily')

    await openChat()
    await card.getByRole(
      'button',
      { name: 'Send to worker' },
    ).click()
    await until({
      what: 'the worker to hear where each comment sits and what led there',
      check: () => worker.received.some(text => text.includes('After pressing or filling in ["#schedules"]:\n- 1: "body > main > p"\n  In "main “Schedules” › p"')
        && text.includes('After pressing or filling in ["#schedules","#hypnos","#new",["#name","Daily"]]:\n- 2: "body > dialog > p"\n  In "dialog “A schedule” › p"')),
    })
    await card.getByRole(
      'button',
      { name: 'Show Runs at noon in the drawing' },
    ).click()
    await inside.getByText('Runs at noon').waitFor()
    await openChat()
    await card.getByRole(
      'button',
      { name: 'Show Every day in the drawing' },
    ).click()
    await inside.getByText('Every day').waitFor()
  },
)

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
  '$name: only the top line of a comment goes to its place, not its text, its microphone or its cross',
  async ({
    viewport,
    touch,
  }) => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<p>Runs at noon</p>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    await view.getByRole(
      'radio',
      { name: 'Comment' },
    ).click()
    await pageIsIn({
      inside,
      mode: 'Comment',
    })
    await inside.getByText('Runs at noon').click()
    const comment = page.locator(`[data-floating-card="${id}"] .comment-card`)
    const text = comment.locator('.composer-text')
    await text.fill('Later')

    await inside.locator('html').evaluate(() => {
      const heard = window as unknown as { timesSentToPlace: number }
      heard.timesSentToPlace = 0
      addEventListener(
        'message',
        ({ data }) => {
          if (data?.othrys?.reveal) {
            heard.timesSentToPlace++
          }
        },
      )
    })

    const timesSentToPlace = async () => {
      await nextFrames({
        page,
        count: 2,
      })

      return inside.locator('html').evaluate(() => (window as unknown as { timesSentToPlace: number }).timesSentToPlace)
    }

    const cross = comment.getByRole(
      'button',
      { name: 'Remove comment' },
    )

    await text.click()
    await page.keyboard.type('Pressed')
    await comment.click({
      position: {
        x: 5,
        y: 20,
      },
    })
    await cross.press('Tab')
    await page.keyboard.type('Tabbed')
    expect(await text.innerText()).toMatch(/Pressed.*Tabbed|Tabbed.*Pressed/)
    expect(await timesSentToPlace()).toBe(0)

    const microphone = comment.getByRole(
      'button',
      { name: 'Dictate comment' },
    )

    const startDictation = () => (touch ? microphone.click() : microphone.press('Enter'))
    await startDictation()

    expect(await timesSentToPlace()).toBe(0)

    await comment.getByRole(
      'button',
      { name: 'Show Runs at noon in the drawing' },
    ).click()
    await expect.poll(timesSentToPlace).toBe(1)

    if (touch) {
      await view.getByRole(
        'button',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    await cross.click()
    await comment.waitFor({ state: 'detached' })
    expect(await timesSentToPlace()).toBe(1)
  },
)

test(
  'a comment whose place does not come back says so',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({
      body: `<p id="code"></p><button onclick="document.querySelector('#code').remove()">Forget</button>
<script>document.querySelector('#code').textContent = 'Code ' + String.fromCharCode(...crypto.getRandomValues(new Uint8Array(20)).map(byte => 97 + byte % 26))</script>`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    const { inside } = await openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    await inside.getByText('Code').waitFor()
    await page.keyboard.press('Alt+KeyC')
    await pageIsIn({
      inside,
      mode: 'Comment',
    })
    await inside.getByText('Code').click()
    const written = card.locator('.comment-card .composer-text')
    await written.fill('Keep this one')
    await page.keyboard.press('Alt+KeyC')
    await pageIsIn({
      inside,
      mode: 'Play',
    })
    await inside.getByRole(
      'button',
      { name: 'Forget' },
    ).click()
    await card.getByRole(
      'button',
      { name: /^Show Code .+ in the drawing$/ },
    ).click()
    await page.getByText('This part of the drawing did not open again').waitFor()
    expect(await written.innerText()).toBe('Keep this one')
  },
)

test.for([
  {
    name: 'computer',
    viewport: COMPUTER,
    touch: false,
    otherWidth: 'Phone',
  },
  {
    name: 'phone',
    viewport: PHONE,
    touch: true,
    otherWidth: 'Computer',
  },
])(
  '$name: Start over shows the drawing as it first opened and keeps the unsent comment and what the bar was set to',
  async ({
    viewport,
    touch,
    otherWidth,
  }) => {
    const {
      titan,
      id,
    } = await taskWithDrawing({
      body: `<style>@keyframes grow { to { width: 100% } } hr { width: 0; animation: grow 1000s linear }</style>
<hr><button onclick="document.querySelector('p').hidden = false">Open the plan</button><p hidden>Paint it blue</p><div style="height: 3000px"></div>`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const comment = page.locator(`[data-floating-card="${id}"] .comment-card`)
    const plan = inside.getByText('Paint it blue')
    const setting = ({ name }: { name: string }) => view.getByRole(
      'radio',
      { name },
    )
    const animatedFor = () => inside.locator('hr').evaluate(line => Number(line.getAnimations()[0]!.currentTime))

    await pressInFrame({
      target: inside.getByRole(
        'button',
        { name: 'Open the plan' },
      ),
    })
    await setting({ name: 'Comment' }).click()
    await pageIsIn({
      inside,
      mode: 'Comment',
    })
    await pressInFrame({ target: plan })
    await comment.locator('.composer-text').fill('Rather green')
    await comment.getByRole(
      'button',
      { name: 'Show Paint it blue in the drawing' },
    ).click()
    await setting({ name: otherWidth }).click()
    await setting({ name: 'Dark' }).click()
    await inside.locator('hr').evaluate(line => {
      line.getAnimations()[0]!.currentTime = 500_000
      scrollTo(
        0,
        700,
      )
    })
    expect(await plan.isVisible()).toBe(true)

    await view.getByRole(
      'button',
      { name: 'Start drawing over' },
    ).click()
    await expect.poll(animatedFor).toBeLessThan(500_000)
    await pageIsIn({
      inside,
      mode: 'Comment',
    })
    await nextFrames({
      page,
      count: 5,
    })
    expect(await plan.isVisible()).toBe(false)
    expect(await inside.locator('html').evaluate(root => [
      scrollY,
      root.style.colorScheme,
    ])).toEqual([
      0,
      'dark',
    ])

    for (const name of [
      'Comment',
      otherWidth,
      'Dark',
    ]) {
      expect(await setting({ name }).getAttribute('aria-checked')).toBe('true')
    }

    expect(await comment.locator('.composer-text').allTextContents()).toEqual(['Rather green'])
  },
)

test(
  'a comment pressed while an earlier one is still on its way to its place is the one that shows',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({
      body: `<button id="schedules">Schedules</button><main></main><button id="new" onclick="document.querySelector('dialog').showModal()">New schedule</button>
<dialog><p>Every day</p></dialog>
<script>document.querySelector('#schedules').onclick = () => {
  document.querySelector('main').innerHTML = '<p>Opening</p>'
  window.finishOpening = () => { document.querySelector('main').innerHTML = '<p>Runs at noon</p>' }
}</script>`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    const { inside } = await openDrawing({ page })
    const comments = page.locator(`[data-floating-card="${id}"] .comment-card`)
    const written = ({ place }: { place: string }) => comments.filter({ hasText: place }).locator('.composer-text')
    const pressTopLine = ({ place }: { place: string }) => comments.getByRole(
      'button',
      { name: `Show ${place} in the drawing` },
    ).click()
    const finishOpening = () => inside.locator('html').evaluate(() => (window as unknown as { finishOpening(): void }).finishOpening())

    const comment = async ({ place }: { place: string }) => {
      await page.keyboard.press('Alt+KeyC')
      await pageIsIn({
        inside,
        mode: 'Comment',
      })
      await inside.getByText(place).click()
      await written({ place }).fill('Later')
      await page.keyboard.press('Alt+KeyC')
      await pageIsIn({
        inside,
        mode: 'Play',
      })
    }

    await inside.getByRole(
      'button',
      { name: 'Schedules' },
    ).click()
    await finishOpening()
    await comment({ place: 'Runs at noon' })
    await inside.getByRole(
      'button',
      { name: 'New schedule' },
    ).click()
    await comment({ place: 'Every day' })

    await pressTopLine({ place: 'Runs at noon' })
    await inside.getByText('Opening').waitFor()
    const address = (await inside.owner().getAttribute('src'))!
    const freshPage = Promise.withResolvers<() => void>()
    await page.route(
      url => url.href.endsWith(address),
      route => freshPage.resolve(() => void route.continue()),
    )
    const answered = page.evaluate(() => new Promise<void>(resolve => {
      addEventListener(
        'message',
        ({ data }) => {
          if (data?.othrysRevealed !== undefined) {
            resolve()
          }
        },
      )
    }))
    await pressTopLine({ place: 'Every day' })
    const letFreshPageLoad = await freshPage.promise
    await answered
    letFreshPageLoad()
    await inside.getByText('Every day').waitFor()
  },
)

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
  '$name: a choice is a comment on its question, survives a reload, is replaced across versions without losing the owner’s words, and is sent only on their press',
  async ({
    viewport,
    touch,
  }) => {
    const pick = ({
      name,
      key,
      text,
    }: {
      name: string
      key: string
      text: string
    }) => `<button onclick="this.parentElement.innerHTML += ''; window.othrys.queueChoice({ key: ${key}, text: '${text}', task: 'forged', version: 99 })">${name}</button>`
    const body = `<h1>Choices</h1><section><b>Which <em>paint</em>?</b><div>${pick({
      name: 'Blue',
      key: "'paint'",
      text: 'Blue',
    })}${pick({
      name: 'Green',
      key: "'paint'",
      text: 'Green',
    })}${pick({
      name: 'No paint',
      key: "'paint'",
      text: '',
    })}</div></section>
<p>Which floor?</p><div>${pick({
  name: 'Wood',
  key: "'floor'",
  text: 'Wood',
})}${pick({
  name: 'No floor',
  key: "'floor'",
  text: '',
})}</div>
<p>Odd keys</p><div>${pick({
  name: 'Long key',
  key: "'a'.repeat(199) + '😀 cut'",
  text: 'Long',
})}${pick({
  name: 'Broken key',
  key: 'String.fromCharCode(0xD800)',
  text: 'Broken',
})}</div>
<p>From before</p><button onclick="window.lavish.queuePrompt('Old call')">Old call</button>`
    const {
      titan,
      id,
      worker,
      show,
    } = await taskWithDrawing({ body })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      inside,
      view,
    } = await openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    const field = card.locator('.composer .composer-text').last()
    const comments = card.locator('.comment-card')

    const answers = async () => Promise.all((await comments.all()).map(async comment => [
      await comment.locator('.comment-quote').textContent(),
      await comment.locator('.composer-text').textContent(),
    ]))

    const openChat = async () => {
      const chat = view.getByRole(
        'button',
        {
          name: 'Chat',
          exact: true,
        },
      )

      if (touch && await chat.isVisible() && !(await field.isVisible())) {
        await chat.click()
      }
    }

    const hideChat = async () => {
      const close = card.getByRole(
        'button',
        { name: 'Close chat' },
      )

      if (await close.isVisible()) {
        await close.click()
      }
    }

    const choose = async ({ name }: { name: string }) => {
      await hideChat()
      await inside.getByRole(
        'button',
        {
          name,
          exact: true,
        },
      ).click()
    }

    await inside.getByRole(
      'heading',
      { name: 'Choices' },
    ).waitFor()
    await openChat()
    await field.fill('My words')
    await choose({ name: 'No paint' })
    await choose({ name: 'Blue' })
    await expect.poll(answers).toEqual([
      [
        'Which paint?',
        'Blue',
      ],
    ])
    await choose({ name: 'Wood' })
    await expect.poll(answers).toEqual([
      [
        'Which paint?',
        'Blue',
      ],
      [
        'Which floor?',
        'Wood',
      ],
    ])
    expect(await field.innerText()).toBe('My words')

    await openChat()
    const paint = comments.first().locator('.composer-text')
    await paint.fill('Blue, but darker')
    await choose({ name: 'Green' })
    await expect.poll(async () => (await answers())[0]).toEqual([
      'Which paint?',
      'Green, but darker',
    ])
    await until({
      what: 'the choices to be saved',
      check: () => readDrafts({ titanId: titan.id })[id]?.comments
        .some(comment => comment.text === 'Green, but darker') === true,
    })
    await page.reload()
    await card.waitFor()

    if (!(await view.isVisible())) {
      await card.getByRole(
        'button',
        { name: 'Open drawing Limits of an account' },
      ).click()
    }

    await openChat()
    await expect.poll(answers).toEqual([
      [
        'Which paint?',
        'Green, but darker',
      ],
      [
        'Which floor?',
        'Wood',
      ],
    ])

    await show({ body: `${body}<p>Second revision</p>` })
    await hideChat()
    await view.getByRole(
      'button',
      { name: 'Show version 2' },
    ).first()
      .click()
    await inside.getByText('Second revision').waitFor()
    await drawingTakesPresses({ inside })
    await choose({ name: 'Blue' })
    await choose({ name: 'No floor' })
    await expect.poll(answers).toEqual([
      [
        'Which paint?',
        'Blue, but darker',
      ],
    ])
    await choose({ name: 'Long key' })
    await choose({ name: 'Broken key' })
    await choose({ name: 'Old call' })
    await until({
      what: 'every key to be saved whole',
      check: () => {
        const keys = readDrafts({ titanId: titan.id })[id]?.comments
          .map(({ drawing }) => drawing?.choice?.key)

        return JSON.stringify(keys) === JSON.stringify([
          'paint',
          `${'a'.repeat(199)}😀`,
          '\uFFFD',
          'legacy:0',
        ])
      },
    })
    expect(worker.received.some(text => text.includes('but darker'))).toBe(false)

    await openChat()
    await card.getByRole(
      'button',
      { name: 'Send to worker' },
    ).click()
    await until({
      what: 'the worker to receive the choices',
      check: () => worker.received.some(text => text.includes('Comments on your drawing "Limits of an account", version 2')
        && text.includes('> Which paint?\n\nBlue, but darker')
        && text.includes('> From before\n\nOld call')
        && text.includes('My words')
        && !text.includes('forged')),
    })
    await expect.poll(() => comments.count()).toBe(0)
  },
)

test(
  'the composer shortcut in an open drawing goes to the composer of its task, and a page cannot take the focus by itself',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<label>Name <input></label>' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    const composer = card.getByRole(
      'textbox',
      { name: 'Message worker' },
    )
    const field = inside.getByRole('textbox')
    const width = ({ name }: { name: string }) => view.getByRole(
      'radio',
      { name },
    )

    const composerHasFocus = () => composer.evaluate(element => element === document.activeElement)

    const shortcutFocusesComposer = async () => {
      await page.keyboard.press('ControlOrMeta+l')
      await expect.poll(composerHasFocus).toBe(true)
    }

    await composer.fill('Half a')
    await field.click()
    await page.keyboard.type('Leo')
    await shortcutFocusesComposer()
    await page.keyboard.type(' thought')
    expect(await composer.innerText()).toBe('Half a thought')
    expect(await field.inputValue()).toBe('Leo')

    await field.click()
    await page.keyboard.press('Alt+KeyC')
    await pageIsIn({
      inside,
      mode: 'Comment',
    })
    await shortcutFocusesComposer()

    await width({ name: 'Phone' }).click()
    await shortcutFocusesComposer()
    await page.keyboard.press('Alt+KeyC')
    await pageIsIn({
      inside,
      mode: 'Play',
    })
    await field.click()
    await shortcutFocusesComposer()

    await width({ name: 'Computer' }).focus()
    await inside.locator('html').evaluate(() => {
      parent.postMessage(
        { othrysComposer: true },
        '*',
      )
      const { othrys } = window as unknown as {
        othrys: {
          queueChoice({
            key,
            text,
          }: Record<'key' | 'text', string>): void
        }
      }
      othrys.queueChoice({
        key: 'paint',
        text: 'Blue',
      })
    })
    await card.locator('.comment-card').filter({ hasText: 'Blue' })
      .waitFor()
    expect(await composerHasFocus()).toBe(false)

    await page.setViewportSize(PHONE)
    await card.getByRole(
      'button',
      { name: 'Close chat' },
    ).click()
    await composer.waitFor({ state: 'hidden' })
    await field.click()
    await shortcutFocusesComposer()
    expect(await composer.isVisible()).toBe(true)
  },
)

test(
  'a choice pressed while the rest of its page is still on the way becomes a comment',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({
      body: `<p>Which paint?</p><button onclick="window.othrys.queueChoice({ key: 'paint', text: 'Blue' })">Blue</button>
<script>document.querySelector('button').click()</script><p>The rest</p>`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    const words = page.locator(`[data-floating-card="${id}"] .comment-card .composer-text`)
    await expect.poll(() => words.allTextContents()).toEqual(['Blue'])
  },
)

test(
  'a choice sent as a tag before choices were comments still shows its words',
  async () => {
    const {
      titan,
      id,
    } = await taskWithDrawing({ body: '<h1>Prices</h1>' })
    await titan.owner({
      args: [
        'task',
        'send',
        'limits',
        '--harness',
        'claude',
        '--text',
        `[@Monthly · Limits of an account · v1](othrys-choice:${id}/limits/1/billing)`,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await pressInChat({
      page,
      id,
    })
    await page.locator(`[data-floating-card="${id}"] .task-chat [data-choice-label]`)
      .getByText(
        'Monthly · Limits of an account · v1',
        { exact: true },
      )
      .waitFor()
  },
)

test(
  'one worker answer links each part to the saved drawing note and reopens its original version',
  async () => {
    const {
      titan,
      id,
      show: showLimits,
      worker,
    } = await taskWithDrawing({
      body: '<h1>A different page with the same title</h1>',
    })
    await showLimits({ body: '<h1>A different page with the same title</h1><p>Second revision</p>' })
    const show = ({
      body,
      afterNotes,
    }: {
      body: string
      afterNotes?: string
    }) => showLimits({
      body,
      afterNotes,
      page: 'prices-next.html',
    })

    await show({ body: '<h1>First price version</h1>' })
    await show({ body: '<h1>Second price version</h1><button>$12</button><button>Yearly total</button>' })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--to-owner',
        '--text',
        'Review these prices.',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    await inside.getByText(
      '$12',
      { exact: true },
    ).waitFor()
    await view.getByRole(
      'radio',
      { name: 'Comment' },
    ).click()

    for (const [
      quote,
      words,
    ] of [
        [
          '$12',
          'Show the monthly price beside the plan.',
        ],
        [
          'Yearly total',
          'Keep the yearly total below it.',
        ],
      ]) {
      await inside.getByText(
        quote!,
        { exact: true },
      ).click()
      const field = card.locator('.comment-card').filter({ hasText: quote! })
        .locator('.composer-text')
      await field.fill(words!)
      await field.press('ControlOrMeta+Enter')
    }

    await card.getByRole(
      'button',
      { name: 'Send to worker and Titan' },
    ).click()
    await until({
      what: 'the worker to receive both owner notes',
      check: () => worker.received.some(text => text.includes('Show the monthly price beside the plan.')
        && text.includes('Keep the yearly total below it.')),
    })
    const request = worker.received.find(text => text.includes('Show the monthly price beside the plan.'))!
    expect(request).not.toContain('othrys-note:')
    const refs = [...request.matchAll(/^Note reference: \{"id":"([^"]+)"/gm)]
    expect(refs).toHaveLength(2)
    await show({
      body: '<h1>Version three</h1>',
      afterNotes: refs.map(ref => ref[1]).join(','),
    })
    await inside.getByText(
      'Version three',
      { exact: true },
    ).waitFor()
    await view.getByRole(
      'button',
      { name: 'Notes followed by version 3' },
    ).click()
    const followed = view.getByRole(
      'dialog',
      { name: 'Notes followed by version 3' },
    )
    await followed.getByText(
      'Show the monthly price beside the plan.',
      { exact: true },
    ).waitFor()
    await followed.getByText(
      'Keep the yearly total below it.',
      { exact: true },
    ).waitFor()
    await followed.press('Escape')
    const reply = `[Invented label](othrys-note:${refs[0]![1]})\nMonthly price now sits beside its plan.\n\n[Another invented label](othrys-note:${refs[1]![1]})\nThe yearly total stays below.\n\nAn inline [wrong words](othrys-note:${refs[0]![1]}) stays a link. Unknown [plain fallback](othrys-note:foreign-note) stays text.\n\nUnknown [![diagram](documents/example.png)](othrys-note:foreign-note) and [**plain words**](othrys-note:foreign-note). Known [documents/leak.png](othrys-note:${refs[0]![1]}).\n\n[Unknown standalone](othrys-note:foreign-note)\nStill an ordinary answer.\n\n\`[literal reference](othrys-note:${refs[0]![1]})\``
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: reply,
        },
      ],
    })
    const answer = card.locator('.message-row').filter({ hasText: 'Monthly price now sits beside its plan.' })
    await answer.getByText(
      'The yearly total stays below.',
      { exact: true },
    ).waitFor()
    expect(await answer.getByText(
      'Invented label',
      { exact: true },
    ).count()).toBe(0)
    expect(await answer.getByText(
      'Another invented label',
      { exact: true },
    ).count()).toBe(0)
    await answer.getByText(
      'Show the monthly price beside the plan.',
      { exact: true },
    ).waitFor()
    await answer.getByText(
      'Keep the yearly total below it.',
      { exact: true },
    ).waitFor()
    await expect.poll(() => answer.innerText()).toContain('Unknown plain fallback stays text.')
    expect(await answer.getByRole(
      'link',
      { name: 'plain fallback' },
    ).count()).toBe(0)
    await answer.getByText(
      'Unknown standalone',
      { exact: true },
    ).waitFor()
    expect(await answer.getByRole(
      'link',
      { name: 'Unknown standalone' },
    ).count()).toBe(0)
    await expect.poll(() => answer.locator('code').allTextContents())
      .toContain(`[literal reference](othrys-note:${refs[0]![1]})`)
    expect(await answer.getByRole(
      'link',
      { name: 'diagram' },
    ).count()).toBe(0)
    expect(await answer.locator('[data-pictures]').count()).toBe(0)
    expect(await answer.locator('strong').filter({ hasText: 'plain words' })
      .count()).toBe(0)
    await answer.locator('p').filter({ hasText: 'An inline' })
      .getByRole(
        'link',
        { name: 'Show note on $12, version 2' },
      )
      .click()
    await view.getByText('You are looking at version 2.').waitFor()
    await inside.getByText(
      '$12',
      { exact: true },
    ).waitFor()
    await inside.getByRole(
      'heading',
      { name: 'Second price version' },
    ).waitFor()
    expect(await inside.getByRole(
      'heading',
      { name: 'A different page with the same title' },
    ).count()).toBe(0)
    await page.reload()
    await answer.getByText(
      'Show the monthly price beside the plan.',
      { exact: true },
    ).waitFor()
  },
)

test(
  'Escape dismisses a text-only chat note and keeps its drawing open',
  async () => {
    const {
      titan,
      id,
      worker,
    } = await taskWithDrawing({ body: '<h1>A drawing stays open</h1>' })
    const note = '4a25314b-c3b1-4e7c-a7b1-6118384abac5'
    const words = 'Keep the price beside the plan name.'
    const envelope = commentReply({
      draft: '',
      comments: [
        {
          id: note,
          messageId: 'saved-plan-message',
          block: 0,
          offset: 0,
          quote: 'Plan name',
          text: words,
        },
      ],
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      text: words,
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        id,
        '--harness',
        'claude',
        '--text',
        envelope,
      ],
    })
    await until({
      what: 'the worker to receive the chat note',
      check: () => worker.received.some(input => input.includes(words)),
    })
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: `[Copy label](othrys-note:${note})\nThe plan is ready.`,
        },
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await pressInChat({
      page,
      id,
    })
    await page.locator(`[data-floating-card="${id}"]`).getByRole(
      'button',
      {
        name: 'Open drawing Limits of an account',
      },
    )
      .click()
    const {
      view,
      inside,
    } = await openDrawing({ page })
    await inside.getByRole(
      'heading',
      { name: 'A drawing stays open' },
    ).waitFor()
    const trigger = page.locator(`[data-floating-card="${id}"]`).getByRole(
      'link',
      { name: 'Show note on Plan name' },
    )
    await trigger.click()
    const noteView = page.getByRole(
      'dialog',
      { name: 'Show note on Plan name' },
    )
    await noteView.getByText(
      words,
      { exact: true },
    ).waitFor()
    await page.keyboard.press('Escape')
    await noteView.waitFor({ state: 'detached' })
    expect(await view.isVisible()).toBe(true)
    await expect.poll(() => trigger.evaluate(element => element === document.activeElement))
      .toBe(true)
  },
)

test(
  'an ordinary page that asks the browser for light or dark follows the Light / Dark switch and not the computer',
  async () => {
    const asksTheBrowser = ({ words }: { words: string }) => `<style>
        body { background: rgb(255, 255, 255) }
        @media screen and (prefers-color-scheme: dark) { body { background: rgb(0, 0, 0) } }
        @supports (display: grid) { @media (prefers-color-scheme: dark) { h1 { --nested: dark } } }
      </style>
      <h1>${words}</h1>
      <picture><source media="(prefers-color-scheme: dark)" srcset="data:image/png;base64,dark"><img alt="Chart" src="data:image/png;base64,light"></picture>
      <p id="started"></p><p id="now"></p>
      <script>
        const dark = matchMedia('(prefers-color-scheme: dark)')
        const say = (id, matches) => { document.getElementById(id).textContent = matches ? 'dark' : 'light' }
        say('started', dark.matches)
        say('now', dark.matches)
        dark.addEventListener('change', event => say('now', event.matches))
      </script>`
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body: asksTheBrowser({ words: 'First' }) })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.emulateMedia({ colorScheme: 'dark' }),
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })

    const looks = () => inside.locator('body').evaluate(body => ({
      background: getComputedStyle(body).backgroundColor,
      nested: getComputedStyle(body.querySelector('h1')!).getPropertyValue('--nested')
        .trim() || 'light',
      picture: body.querySelector('img')!.currentSrc.split(',')[1],
      started: body.querySelector('#started')!.textContent,
      now: body.querySelector('#now')!.textContent,
    }))
    const switchTo = ({ name }: { name: 'Light' | 'Dark' }) => view.getByRole(
      'radio',
      {
        name,
        exact: true,
      },
    ).click()
    const LIGHT = {
      background: 'rgb(255, 255, 255)',
      nested: 'light',
      picture: 'light',
      now: 'light',
    }
    const DARK = {
      background: 'rgb(0, 0, 0)',
      nested: 'dark',
      picture: 'dark',
      now: 'dark',
    }
    await expect.poll(looks).toEqual({
      ...DARK,
      started: 'dark',
    })

    await switchTo({ name: 'Light' })
    await expect.poll(looks).toEqual({
      ...LIGHT,
      started: 'dark',
    })
    const heading = inside.getByRole('heading')
    await heading.evaluate(() => {
      const late = document.createElement('style')
      late.textContent = '@media (prefers-color-scheme: dark) { h1 { font-style: italic } }'
      document.head.append(late)
    })
    const lateStyle = () => heading.evaluate(element => getComputedStyle(element).fontStyle)
    expect(await lateStyle()).toBe('normal')
    await switchTo({ name: 'Dark' })
    await expect.poll(lateStyle).toBe('italic')
    await switchTo({ name: 'Light' })
    await expect.poll(lateStyle).toBe('normal')

    await show({ body: asksTheBrowser({ words: 'Second' }) })
    await inside.getByRole(
      'heading',
      { name: 'Second' },
    ).waitFor()
    await expect.poll(looks).toEqual({
      ...LIGHT,
      started: 'light',
    })

    await switchTo({ name: 'Dark' })
    await expect.poll(looks).toEqual({
      ...DARK,
      started: 'light',
    })
  },
)

test.for([
  {
    name: 'computer',
    viewport: COMPUTER,
    touch: false,
    onlyOn: 'Phone',
    other: 'Computer',
    width: PHONE.width,
  },
  {
    name: 'phone',
    viewport: PHONE,
    touch: true,
    onlyOn: 'Computer',
    other: 'Phone',
    width: 1200,
  },
])(
  '$name: a version made for one width and one look shows that way, says why the other buttons are off, and the next one has them on again',
  async ({
    viewport,
    touch,
    onlyOn,
    other,
    width,
  }) => {
    const body = '<h1>A, B or C</h1>'
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
      beforeLoad: ({ page }) => page.emulateMedia({ colorScheme: 'light' }),
    })
    await pressInChat({
      page,
      id,
    })
    const {
      view,
      inside,
    } = await openDrawing({ page })
    const shows = async () => ({
      width: await view.locator('iframe[aria-label]').evaluate(frame => (frame as HTMLIFrameElement).offsetWidth),
      scheme: await inside.locator('html').evaluate(root => getComputedStyle(root).colorScheme),
    })
    const button = ({ name }: { name: string }) => view.getByRole(
      'radio',
      {
        name,
        exact: true,
      },
    )
    const off = async () => (await view.locator('[role=radio][aria-disabled=true]').allTextContents())
    const tooltip = page.getByRole('tooltip')
    await inside.getByRole(
      'heading',
      { name: 'A, B or C' },
    ).waitFor()
    expect(await off()).toEqual([])
    await expect.poll(shows).toMatchObject({ scheme: 'light' })
    const before = await shows()

    const showMadeForOne = () => show({
      body,
      madeFor: [
        '--only-on',
        onlyOn.toLowerCase(),
        '--only-in',
        'dark',
      ],
    })
    expect((await showMadeForOne()).version).toBe(2)
    await expect.poll(off).toEqual([
      other,
      'Light',
    ])
    const madeForOneShows = {
      width,
      scheme: 'dark',
    }
    await expect.poll(shows).toEqual(madeForOneShows)

    const reasons = {
      [other]: `Your agent made this drawing for a ${onlyOn.toLowerCase()} only. Want a ${other.toLowerCase()} version? Ask your agent for one, and this button turns on.`,
      Light: 'Your agent made this drawing in dark only. Want a light version? Ask your agent for one, and this button turns on.',
    }

    for (const [
      name,
      reason,
    ] of Object.entries(reasons)) {
      expect(await button({ name }).getAttribute('aria-description')).toBe(reason)

      if (touch) {
        await button({ name }).tap({ force: true })
      } else {
        await button({ name }).hover()
      }

      await expect.poll(() => tooltip.allTextContents()).toEqual([reason])
    }

    await button({ name: 'Dark' }).press('ArrowLeft')
    await expect.poll(() => tooltip.allTextContents()).toEqual([reasons.Light])
    expect(await button({ name: 'Light' }).evaluate(element => element === document.activeElement)).toBe(true)
    await button({ name: 'Light' }).press('ArrowRight')
    expect(await button({ name: 'Dark' }).evaluate(element => element === document.activeElement)).toBe(true)

    expect((await show({ body })).version).toBe(3)
    await expect.poll(off).toEqual([])
    await expect.poll(shows).toEqual(before)

    await button({ name: onlyOn }).click()
    await button({ name: 'Dark' }).click()
    await showMadeForOne()
    await expect.poll(off).toEqual([
      other,
      'Light',
    ])

    for (const name of Object.keys(reasons)) {
      await button({ name }).click({ force: true })
    }

    await show({ body })
    await expect.poll(off).toEqual([])
    await expect.poll(shows).toEqual(madeForOneShows)
  },
)

test(
  'a finished drawing opens its retained numbered version after cleanup',
  async () => {
    const {
      titan,
      id,
      show,
    } = await taskWithDrawing({ body: '<h1>First version</h1>' })
    await show({ body: '<h1>Retained version</h1>' })
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    await until({
      what: 'cleanup enabled immediately',
      check: () => readSettings().settings.doneAfterHours === 0,
    })
    await titan.owner({
      args: [
        'outcome',
        id,
        'done',
      ],
    })
    await until({
      what: 'the retained version',
      check: () => {
        const drawing = loadTitan({ titanId: titan.id }).state.cards[id]?.drawings?.[0]

        return drawing?.versions.length === 1 && drawing.versions[0]?.number === 2
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: COMPUTER,
    })
    await pressInChat({
      page,
      id,
    })
    const { inside } = await openDrawing({ page })
    await inside.getByRole(
      'heading',
      { name: 'Retained version' },
    ).waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Close drawing',
        exact: true,
      },
    ).click()
    const tile = page.getByRole(
      'button',
      {
        name: 'Open drawing Limits of an account',
        exact: true,
      },
    )
    await expect(tile.locator('iframe')).toHaveAttribute(
      'src',
      new RegExp(`/drawings/${id}/`),
    )
  },
)
