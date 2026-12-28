// Runs for: apps/server/drawings, apps/server/chat, apps/server/connection, apps/web/src/drawings, apps/web/src/chat, apps/web/src/tasks
// Holds: a page shown again becomes the next version of a drawing and every version keeps its address, an address opens one version and never holds the token, one press on a task in Titan's message opens it with its drawing on a computer and a phone while the drawing is news, notes on a drawing go with one Send and wake its worker, a drawing cannot reach Othrys, and a drawing choice tag survives reloads, replacement, refusal and the queue and is sent only by the owner.
import { globSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { loadTitan } from '#store/store.ts'
import { readDrafts } from '#chat/drafts/files.ts'
import { drawingPageFiles } from '../setup/drawing-page.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { commentReply } from '#web-chat/chat.ts'
import { appendRecords } from '../setup/transcripts.ts'
import { openTitan } from '../setup/browser/page.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'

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
    page = 'limits.html',
  }: {
    body: string
    page?: string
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
    } = openDrawing({ page })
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
    const { inside } = openDrawing({ page })
    await inside.getByText('Still here').waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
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
    } = openDrawing({ page })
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

test(
  'the worker hears which parts of a page run out of a phone, and the drawing is shown all the same',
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
      'wide.html',
    )
    writeFileSync(
      page,
      '<!doctype html><title>Wide</title><p>Fits</p><div class="row" style="width: 600px">Resets on Monday</div>',
    )
    const shown = await titan.owner({
      args: [
        'drawing',
        '--task',
        'limits',
        '--page',
        page,
      ],
    })
    expect(shown.version).toBe(1)
    expect(shown.tooWide).toEqual([expect.stringMatching(/^div\.row "Resets on Monday" ends at 6\d\d px$/)])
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
    const inside = page.locator(`[data-floating-card="${id}"] iframe`).contentFrame()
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
  '$name: drawing choice tags survive reloads, replace across versions and send only on the owner’s press',
  async ({
    viewport,
    touch,
  }) => {
    const body = `<h1>Choices</h1><button onclick="window.othrys.queueChoice({key:'unknown',text:''})">Unknown clear</button>
<button onclick="window.othrys.queueChoice({key:'paint',text:'Blue',task:'forged',drawing:'forged',version:99})">Blue</button>
<button onclick="window.othrys.queueChoice({key:'other',text:'Blue'})">Other blue</button>
<button onclick="window.othrys.queueChoice({key:'other',text:'Green'})">Other green</button>
<button onclick="window.othrys.queueChoice({key:'other',text:''})">Other clear</button>
<button onclick="window.othrys.queueChoice({key:'paint',text:'Green'})">Green</button>
<button onclick="window.othrys.queueChoice({key:'paint',text:''})">Clear</button>
<button onclick="window.othrys.queueChoice({key:'a'.repeat(199)+'😀',text:'Boundary'})">Boundary</button>
<button onclick="window.othrys.queueChoice({key:String.fromCharCode(0xD800),text:'Malformed'})">Malformed</button>
<button onclick="window.lavish.queuePrompt('Legacy choice')">Old choice</button><button onclick="window.lavish.queuePrompt('Another legacy choice')">Old other</button>
<button onclick="document.querySelector('output').textContent=String(window.lavish.snapshot)">Inspect old API</button><output></output>`
    const {
      titan,
      id,
      worker,
      show,
    } = await taskWithDrawing({ body })
    await show({ body: body + '<p>Second revision</p>' })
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
    } = openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    const field = card.locator('.composer .composer-text').last()
    const labels = field.locator('[data-choice-label]')

    const hideChat = async () => {
      const close = card.getByRole(
        'button',
        {
          name: 'Close chat',
          exact: true,
        },
      )

      if (await close.isVisible()) {
        await close.click()
      }
    }

    const pick = async ({ name }: { name: string }) => {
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

    if (touch) {
      await view.getByRole(
        'button',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    await field.fill('My words')
    await pick({ name: 'Unknown clear' })

    if (touch) {
      await view.getByRole(
        'button',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    await expect.poll(() => field.innerText()).toBe('My words')
    await pick({ name: 'Blue' })
    await expect.poll(() => labels.allTextContents()).toEqual(['Blue · Limits of an account · v2'])
    await pick({ name: 'Other blue' })
    await expect.poll(() => labels.allTextContents()).toEqual([
      'Blue · Limits of an account · v2',
      'Blue · Limits of an account · v2',
    ])
    await pick({ name: 'Other green' })
    await expect.poll(() => labels.allTextContents()).toEqual([
      'Blue · Limits of an account · v2',
      'Green · Limits of an account · v2',
    ])
    await pick({ name: 'Other clear' })
    await expect.poll(() => labels.count()).toBe(1)
    await until({
      what: 'choice draft to be durable',
      check: () => readDrafts({ titanId: titan.id })[id]?.text.includes(`othrys-choice:${id}/limits/2/paint`) === true,
    })
    await page.reload()
    await card.waitFor()

    if (!(await view.isVisible())) {
      await card.getByRole(
        'button',
        { name: 'Open drawing Limits of an account' },
      ).click()
    }

    if (touch) {
      await view.getByRole(
        'button',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    await expect.poll(() => labels.allTextContents()).toEqual(['Blue · Limits of an account · v2'])
    await hideChat()
    await view.getByRole(
      'button',
      { name: 'Close drawing' },
    ).click()
    await card.getByRole(
      'button',
      { name: 'Open drawing Limits of an account' },
    ).click()
    await show({ body: body + '<p>Third revision</p>' })
    await inside.getByText(
      'Third revision',
      { exact: true },
    ).waitFor()
    await pick({ name: 'Green' })
    await expect.poll(() => labels.allTextContents()).toEqual(['Green · Limits of an account · v3'])
    expect(await field.innerText()).toContain('My words')
    expect(await field.innerText()).not.toContain(id)
    expect(await field.innerText()).not.toContain('forged')
    expect(worker.received.some(text => text.includes('othrys-choice:'))).toBe(false)
    await field.getByRole(
      'button',
      {
        name: 'Remove choice Green · Limits of an account · v3',
        exact: true,
      },
    ).click()
    await expect.poll(() => labels.count()).toBe(0)
    await pick({ name: 'Blue' })
    await pick({ name: 'Clear' })
    await expect.poll(() => labels.count()).toBe(0)
    await pick({ name: 'Old choice' })
    await pick({ name: 'Old other' })
    await pick({ name: 'Old choice' })
    await expect.poll(() => labels.allTextContents()).toEqual([
      'Legacy choice · Limits of an account · v3',
      'Another legacy choice · Limits of an account · v3',
    ])
    await pick({ name: 'Inspect old API' })
    await inside.locator('output').getByText('undefined')
      .waitFor()

    if (touch) {
      await view.getByRole(
        'button',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    if (touch) {
      await card.getByRole(
        'button',
        {
          name: 'Send to worker',
          exact: true,
        },
      ).click()
    } else {
      await field.press('ControlOrMeta+Enter')
    }

    await until({
      what: 'owner-sent choices to reach worker',
      check: () => worker.received.some(text => text.includes(`othrys-choice:${id}/limits/3/`) && text.includes('Legacy choice · Limits of an account · v3')),
    })
    await expect.poll(() => labels.count()).toBe(0)
    await card.locator('.task-chat [data-choice-label]').filter({ hasText: /^Legacy choice · Limits of an account · v3$/ })
      .waitFor()
    await pick({ name: 'Blue' })
    await expect.poll(() => labels.allTextContents()).toEqual(['Blue · Limits of an account · v3'])
    await pick({ name: 'Boundary' })
    await pick({ name: 'Malformed' })
    await expect.poll(() => labels.allTextContents()).toEqual([
      'Blue · Limits of an account · v3',
      'Boundary · Limits of an account · v3',
      'Malformed · Limits of an account · v3',
    ])
    await until({
      what: 'Unicode choice keys saved without broken surrogates',
      check: () => {
        const text = readDrafts({ titanId: titan.id })[id]?.text ?? ''

        return text.includes('%F0%9F%98%80') && text.includes('/%EF%BF%BD)')
      },
    })
  },
)

test(
  'choice tags use the existing refusal recovery, retry and editable queue text',
  async () => {
    const {
      titan,
      id,
      worker,
      taskFolder,
    } = await taskWithDrawing({
      harness: 'codex',
      body: '<button onclick="window.othrys.queueChoice({key:\'billing\',text:\'Monthly &amp;copy; $choice-check\'})">Monthly</button>',
    })
    const skill = join(
      taskFolder,
      '.agents',
      'skills',
      'choice-check',
    )
    mkdirSync(
      skill,
      { recursive: true },
    )
    writeFileSync(
      join(
        skill,
        'SKILL.md',
      ),
      '---\nname: choice-check\ndescription: Check a drawing choice\n---\nCheck the choice.',
    )
    let refuse = true
    const attempts: string[] = []
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const {
              id: request,
              scope,
              name,
              args,
            } = JSON.parse(String(message)) as {
              id?: string
              scope?: string
              name?: string
              args?: string[]
            }

            if (name === 'task' && args?.[0] === 'send' && args.some(arg => arg.includes('othrys-choice:'))) {
              attempts.push(args[args.indexOf('--event-id') + 1]!)

              if (refuse) {
                socket.send(JSON.stringify({
                  type: 'error',
                  scope,
                  id: request,
                  code: 'CONFLICT',
                  error: 'This message cannot be delivered',
                  saved: false,
                }))

                return
              }
            }

            server.send(message)
          })
        },
      ),
    })
    await pressInChat({
      page,
      id,
    })
    const { inside } = openDrawing({ page })
    const card = page.locator(`[data-floating-card="${id}"]`)
    const field = card.locator('.composer .composer-text').last()
    const labels = field.locator('[data-choice-label]')
    await inside.getByRole(
      'button',
      {
        name: 'Monthly',
        exact: true,
      },
    ).click()
    await expect.poll(() => labels.allTextContents()).toEqual(['Monthly &copy; $choice-check · Limits of an account · v1'])
    await field.press('Enter')
    const row = card.locator('.message-row').filter({ has: page.locator('[data-choice-label]').filter({ hasText: 'Monthly &copy; $choice-check · Limits of an account · v1' }) })
      .last()
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    await page.reload()
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    await row.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).click()
    await row.waitFor({ state: 'detached' })
    await expect.poll(() => labels.allTextContents()).toEqual(['Monthly &copy; $choice-check · Limits of an account · v1'])
    await field.press('Enter')
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    refuse = false
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).click()
    await until({
      what: 'one choice after refusal recovery and retry',
      check: () => worker.received.filter(text => text.includes('othrys-choice:')).length === 1,
    })
    expect(attempts).toHaveLength(3)
    expect(attempts[1]).toBe(attempts[2])
    const busy = othrys.codex.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => busy.release())
    await titan.owner({
      args: [
        'task',
        'send',
        'limits',
        '--harness',
        'codex',
        '--text',
        'A long drawing turn',
      ],
    })
    await until({
      what: 'worker turn held for queue edit',
      check: () => worker.received.some(text => text.includes('A long drawing turn')),
    })

    if (!(await inside.getByRole(
      'button',
      {
        name: 'Monthly',
        exact: true,
      },
    ).isVisible())) {
      await card.getByRole(
        'button',
        { name: 'Open drawing Limits of an account' },
      ).click()
    }

    await inside.getByRole(
      'button',
      {
        name: 'Monthly',
        exact: true,
      },
    ).click()
    await card.getByRole(
      'button',
      {
        name: 'More ways to send',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'menu',
      { name: 'Ways to send' },
    ).getByRole(
      'button',
      { name: /^Queue/ },
    )
      .click()
    const queued = card.getByRole(
      'list',
      {
        name: 'Queued messages',
        exact: true,
      },
    )
    await queued.getByRole(
      'button',
      { name: /Monthly/ },
    ).waitFor()
    expect(await queued.innerText()).toContain('Monthly &copy; $choice-check')
    expect(worker.received.filter(text => text.includes('othrys-choice:'))).toHaveLength(1)
    await queued.locator('[data-queue-message]').click()
    const editor = card.getByRole(
      'textbox',
      {
        name: 'Edit queued message',
        exact: true,
      },
    )
    await editor.locator('[data-choice-label]').waitFor()
    await editor.press('ControlOrMeta+End')
    await page.keyboard.type(' Keep this choice')
    await editor.press('Enter')
    await queued.getByRole(
      'button',
      { name: /Keep this choice/ },
    ).waitFor()
    await card.getByRole(
      'button',
      {
        name: 'Remove queued message',
        exact: true,
      },
    ).click()
    await expect.poll(() => labels.allTextContents()).toEqual(['Monthly &copy; $choice-check · Limits of an account · v1'])
    expect(await field.innerText()).toContain('Keep this choice')
    await card.getByRole(
      'button',
      {
        name: 'More ways to send',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'menu',
      { name: 'Ways to send' },
    ).getByRole(
      'button',
      { name: /^Queue/ },
    )
      .click()
    await queued.getByRole(
      'button',
      { name: /Keep this choice/ },
    ).waitFor()
    busy.release()
    await until({
      what: 'edited queued choice to reach worker',
      check: () => worker.received.some(text => text.includes('othrys-choice:') && text.includes('Keep this choice')),
    })
    expect(worker.received.filter(text => text.includes('othrys-choice:'))).toHaveLength(2)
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
    const show = ({ body }: { body: string }) => showLimits({
      body,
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
    } = openDrawing({ page })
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
    await show({ body: '<h1>Version three</h1>' })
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
    const saved = await titan.page()
    const { thread } = await saved.send({
      name: 'thread',
      args: [id],
    }) as unknown as { thread: ThreadPage }
    await saved.close()
    const sent = thread.entries.find(entry => entry.text.includes('Note reference: '))!
    const refs = [...sent.text.matchAll(/"id":"([^"]+)"/g)]
    expect(refs).toHaveLength(2)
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
    } = openDrawing({ page })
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
