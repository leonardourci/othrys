// Runs for: apps/web/src/app, apps/server/memory, apps/web/src/memory, apps/web/src/poleis
// Holds: on a phone, memory files open from Settings; a file follows edits on disk until the owner types, then saves by itself, also when its window closes; a refused save keeps the text in the window; a file that changed under the owner's text keeps both until the owner chooses, also after the window closes; Settings closing under the window, by its shortcut or by Back, loses no text.
import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Page, WebSocketRoute } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { memoryFilePath } from '../setup/memory-path.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

async function openMemories({ page }: { page: Page }) {
  await page.getByRole(
    'button',
    {
      name: 'Settings',
      exact: true,
    },
  ).click()
  await page.getByRole(
    'navigation',
    { name: 'Settings sections' },
  )
    .getByRole(
      'button',
      {
        name: 'Poleis and projects',
        exact: true,
      },
    )
    .click()
}

test(
  'the header and phone sheet omit Memory, memory files open from Settings, a file follows edits on disk until the owner types, saves by itself, and a file that changed under the text asks which one stays',
  async () => {
    const path = memoryFilePath({ file: 'projects/phone.md' })
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      'first',
    )
    const modified = new Date('2026-11-01T00:00:00.000Z')
    utimesSync(
      path,
      modified,
      modified,
    )
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const identity = await page.locator('meta[name="othrys-titan"]').getAttribute('content')
    expect(identity).toBeTruthy()
    await page.addInitScript(
      ({ identity }) => {
        sessionStorage.setItem(
          `othrys:${identity}:restore`,
          JSON.stringify({ page: 'memory' }),
        )
      },
      { identity },
    )
    await page.reload()
    const mainPages = page.getByRole(
      'navigation',
      { name: 'Main pages' },
    )
    await mainPages.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).waitFor()
    expect(await mainPages.getByRole(
      'button',
      {
        name: 'Memory',
        exact: true,
      },
    ).count()).toBe(0)
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
      .waitFor()
    await page.setViewportSize(PHONE)
    await page.getByRole(
      'button',
      { name: 'open navigation' },
    ).click()
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
    await sheet.waitFor()
    expect(await sheet.getByRole(
      'button',
      {
        name: 'Memory',
        exact: true,
      },
    ).count()).toBe(0)
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    await openMemories({ page })
    await page.getByRole(
      'region',
      { name: 'Shared by all' },
    )
      .getByRole(
        'button',
        { name: /^projects\/phone\.md/ },
      )
      .click()
    const dialog = page.getByRole(
      'dialog',
      { name: 'projects/phone.md' },
    )
    await dialog.getByRole('document').getByText('first')
      .waitFor()
    await dialog.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    const text = dialog.getByRole(
      'textbox',
      { name: 'projects/phone.md text' },
    )
    const shows = ({ value }: { value: string }) => until({
      what: `the editor to show "${value}"`,
      check: async () => await text.inputValue() === value,
    })
    await shows({ value: 'first' })

    const replacement = `${path}.tmp`
    writeFileSync(
      replacement,
      'agent',
    )
    utimesSync(
      replacement,
      modified,
      modified,
    )
    renameSync(
      replacement,
      path,
    )
    await shows({ value: 'agent' })

    const saved = ({ value }: { value: string }) => until({
      what: `"${value}" on disk`,
      check: () => readFileSync(
        path,
        'utf8',
      ) === value,
    })
    await text.fill('mine')
    await saved({ value: 'mine' })

    await text.fill('mine again')
    writeFileSync(
      path,
      'third, from an agent',
    )
    await dialog.getByText('This file changed on disk while you edited it.').waitFor()
    await expect(text.inputValue()).resolves.toBe('mine again')
    await dialog.getByRole(
      'button',
      { name: 'Close' },
    ).click()
    await page.getByRole(
      'button',
      { name: /^projects\/phone\.md/ },
    ).click()
    await dialog.getByRole(
      'button',
      { name: 'Keep mine' },
    ).click()
    await saved({ value: 'mine again' })
    await dialog.getByText('This file changed on disk while you edited it.').waitFor({ state: 'hidden' })

    await dialog.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    await text.fill('typed and closed at once')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await saved({ value: 'typed and closed at once' })
  },
)

test(
  'text typed while an earlier save is under way still reaches the file when the window closes, and a refused one stays in the window or is there when it opens again',
  async () => {
    const file = 'projects/slow-save.md'
    const path = memoryFilePath({ file })
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      'start',
    )
    const held: (() => void)[] = []
    const page = await openTitan({
      port: othrys.port(),
      titanId: (await othrys.titan()).id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))
              const savedText = sent.name === 'memory' && sent.args?.[0] === 'save' ? sent.args[2] : ''

              if (savedText === 'does not fit') {
                socket.send(JSON.stringify({
                  type: 'error',
                  scope: sent.scope,
                  id: sent.id,
                  code: 'UNKNOWN',
                  error: 'The disk is full',
                }))
              } else if (savedText.startsWith('first')) {
                held.push(() => server.send(message))
              } else {
                server.send(message)
              }
            })
          },
        )
      },
    })
    const dialog = page.getByRole(
      'dialog',
      { name: file },
    )
    const text = dialog.getByRole(
      'textbox',
      { name: `${file} text` },
    )

    const open = async () => {
      await page.getByRole(
        'button',
        { name: /^projects\/slow-save\.md/ },
      ).click()
      await dialog.getByRole(
        'radio',
        { name: 'Raw' },
      ).click()
    }

    const typeDuringSaveAndClose = async ({
      first,
      then,
    }: {
      first: string
      then: string
    }) => {
      await text.fill(first)
      await until({
        what: 'the first save to be under way',
        check: () => held.length === 1,
      })
      await text.fill(then)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    }

    await openMemories({ page })
    const saved = ({ value }: { value: string }) => until({
      what: `"${value}" on disk`,
      check: () => readFileSync(
        path,
        'utf8',
      ) === value,
    })
    await open()
    await text.fill('does not fit')
    await dialog.getByRole('alert').filter({ hasText: 'The disk is full' })
      .waitFor()
    expect(await text.inputValue()).toBe('does not fit')
    await text.fill('fits')
    await saved({ value: 'fits' })

    await typeDuringSaveAndClose({
      first: 'first',
      then: 'typed after it',
    })
    held.pop()!()
    await saved({ value: 'typed after it' })

    await open()
    await typeDuringSaveAndClose({
      first: 'first again',
      then: 'typed over an agent',
    })
    writeFileSync(
      path,
      'from an agent',
    )
    held.pop()!()
    await page.getByText('Open it again to find your text.').waitFor()
    await open()
    await dialog.getByText('This file changed on disk while you edited it.').waitFor()
    expect(await text.inputValue()).toBe('typed over an agent')
    expect(readFileSync(
      path,
      'utf8',
    )).toBe('from an agent')
  },
)

test(
  'a memory window stays open under the typing while the connection is lost, and the whole text is saved once it is back',
  async () => {
    const file = 'projects/typed-offline.md'
    const path = memoryFilePath({ file })
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      'start',
    )
    const sockets: WebSocketRoute[] = []
    let isLost = false
    let refusals = 0
    const page = await openTitan({
      port: othrys.port(),
      titanId: (await othrys.titan()).id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          if (isLost) {
            refusals++
            void socket.close()

            return
          }

          socket.connectToServer()
          sockets.push(socket)
        },
      ),
    })
    const dialog = page.getByRole(
      'dialog',
      { name: file },
    )
    const text = dialog.getByRole(
      'textbox',
      { name: `${file} text` },
    )
    await openMemories({ page })
    await page.getByRole(
      'button',
      { name: /^projects\/typed-offline\.md/ },
    ).click()
    await dialog.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    await text.fill('typed before')

    isLost = true
    await Promise.all(sockets.map(socket => socket.close()))
    await until({
      what: 'the page to try to connect again',
      check: () => refusals > 0,
    })
    expect(await text.count()).toBe(1)
    await page.keyboard.type(' and while offline')
    expect(await text.inputValue()).toBe('typed before and while offline')

    isLost = false
    await until({
      what: 'the whole text on disk',
      check: () => readFileSync(
        path,
        'utf8',
      ) === 'typed before and while offline',
    })
    expect(await text.count()).toBe(1)
  },
)

test(
  'text typed in a memory window is kept when Settings closes under it, by its shortcut or by Back',
  async () => {
    const file = 'projects/left-open.md'
    const path = memoryFilePath({ file })
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      'start',
    )
    const saves: string[] = []
    const page = await openTitan({
      port: othrys.port(),
      titanId: (await othrys.titan()).id,
      beforeLoad: async ({ page }) => {
        page.on(
          'websocket',
          socket => socket.on(
            'framesent',
            ({ payload }) => {
              const sent = JSON.parse(String(payload))

              if (sent.name === 'memory' && sent.args?.[0] === 'save') {
                saves.push(sent.args[2])
              }
            },
          ),
        )
      },
    })
    const dialog = page.getByRole(
      'dialog',
      { name: file },
    )
    const text = dialog.getByRole(
      'textbox',
      { name: `${file} text` },
    )
    const changedOnDisk = dialog.getByText('This file changed on disk while you edited it.')

    const open = async () => {
      await openMemories({ page })
      await page.getByRole(
        'button',
        { name: /^projects\/left-open\.md/ },
      ).click()
      await dialog.getByRole(
        'radio',
        { name: 'Raw' },
      ).click()
    }

    await open()
    await text.fill('mine')
    writeFileSync(
      path,
      'from an agent',
    )
    await changedOnDisk.waitFor()
    await text.fill('mine, typed before the shortcut')
    await page.keyboard.press('ControlOrMeta+Comma')
    await dialog.waitFor({ state: 'detached' })

    await open()
    await changedOnDisk.waitFor()
    expect(await text.inputValue()).toBe('mine, typed before the shortcut')
    await dialog.getByRole(
      'button',
      { name: 'Keep mine' },
    ).click()
    await changedOnDisk.waitFor({ state: 'hidden' })

    const last = 'mine, typed before Back'
    await text.fill(last)
    await page.goBack()
    await page.waitForURL(/\/settings\/$/)
    await page.goBack()
    await page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    ).waitFor({ state: 'detached' })
    await dialog.waitFor({ state: 'detached' })
    await until({
      what: 'the last text on disk',
      check: () => readFileSync(
        path,
        'utf8',
      ) === last,
    })
    expect(saves.filter(saved => saved === last)).toHaveLength(1)
  },
)

test(
  'a memory far larger than a chat message saves from its window',
  async () => {
    const file = 'projects/large.md'
    const path = memoryFilePath({ file })
    const large = 'A "quoted" line\n'.repeat(5000)
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      large,
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: (await othrys.titan()).id,
    })
    await openMemories({ page })
    await page.getByRole(
      'button',
      { name: /^projects\/large\.md/ },
    ).click()
    const dialog = page.getByRole(
      'dialog',
      { name: file },
    )
    await dialog.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    const field = dialog.getByRole(
      'textbox',
      { name: `${file} text` },
    )
    await expect.poll(() => field.inputValue()).toBe(large)
    await field.focus()
    await field.evaluate(element => {
      const input = element as HTMLTextAreaElement
      input.setSelectionRange(
        input.value.length,
        input.value.length,
      )
    })
    await page.keyboard.insertText('and one more')
    await until({
      what: 'the large text on disk',
      check: () => readFileSync(
        path,
        'utf8',
      ) === `${large}and one more`,
    })
  },
)

const paste = ({
  page,
  text,
  picture = false,
}: {
  page: Page
  text?: string
  picture?: boolean
}) => page.evaluate(
  ({
    text,
    pixel,
  }) => {
    const clipboardData = new DataTransfer()

    if (text) {
      clipboardData.setData(
        'text/plain',
        text,
      )
    }

    if (pixel) {
      clipboardData.items.add(new File(
        [
          Uint8Array.from(
            atob(pixel),
            character => character.charCodeAt(0),
          ),
        ],
        'shot.png',
        { type: 'image/png' },
      ))
    }

    document.activeElement!.dispatchEvent(new ClipboardEvent(
      'paste',
      {
        clipboardData,
        bubbles: true,
        cancelable: true,
      },
    ))
  },
  {
    text,
    pixel: picture ? PIXEL : undefined,
  },
)

test(
  'a pasted picture and link go to the caret of the raw text and to the end of the Markdown, and a link pasted over words links them',
  async () => {
    const file = 'projects/pasted.md'
    const path = memoryFilePath({ file })
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      'See the guide.\n',
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: (await othrys.titan()).id,
    })
    await openMemories({ page })
    await page.getByRole(
      'button',
      { name: /^projects\/pasted\.md/ },
    ).click()
    const dialog = page.getByRole(
      'dialog',
      { name: file },
    )
    const document = dialog.getByRole('document')
    await document.getByText('See the guide.').waitFor()
    const onDisk = () => readFileSync(
      path,
      'utf8',
    )

    await paste({
      page,
      picture: true,
    })
    await until({
      what: 'the picture at the end of the file',
      check: () => /^See the guide\.\n\n\[image: \/[^\]]+\.png\]\n$/.test(onDisk()),
    })
    const [
      , picture,
    ] = /\[image: (.+)\]/.exec(onDisk())!
    expect(readFileSync(picture!).toString('base64')).toBe(PIXEL)
    const image = document.locator('img').first()
    await until({
      what: 'the picture to show',
      check: () => image.evaluate(element => (element as HTMLImageElement).naturalWidth === 1),
    })
    await paste({
      page,
      text: 'https://example.com/end',
    })
    await until({
      what: 'the link at the end of the file',
      check: () => onDisk().endsWith('.png]\n\nhttps://example.com/end\n'),
    })

    await dialog.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    const text = dialog.getByRole(
      'textbox',
      { name: `${file} text` },
    )
    await text.fill('See the guide.')
    await text.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(
      'See '.length,
      'See the guide'.length,
    ))
    await paste({
      page,
      text: 'https://example.com/guide',
    })
    await until({
      what: 'the words to become a link',
      check: () => onDisk() === 'See [the guide](https://example.com/guide).',
    })
    await text.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(
      0,
      0,
    ))
    await paste({
      page,
      picture: true,
    })
    await until({
      what: 'the picture at the caret',
      check: () => /^\[image: \/[^\]]+\.png\]See \[the guide\]/.test(onDisk()),
    })
  },
)
