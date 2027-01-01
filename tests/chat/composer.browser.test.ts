// Runs for: apps/server/messages, apps/web/src/accounts, apps/web/src/agents, apps/web/src/chat
// Holds: each chat's composer shows the focus shortcut with the platform's label until it has focus or typed text, keeps it beside chips alone, keeps it in a narrow window and shows none on a touch screen. The caret is drawn right after the last letter typed past chips, wide and at phone size. Arrows, Shift+arrows, Backspace, Delete and a chip's × treat each chip as one unit, and an @ or / right after a chip opens its picker. The message keeps every chip's Markdown through copy, paste, cut, Undo, Redo and new lines; Undo reselects a cut, closes the @ picker, takes back a whole uploaded image, and takes back only a mention added from the menu even after an edit the browser announced but never made; a word still in composition enables Send. In Chromium and WebKit, wide and at phone size, Enter starts a new line on a touch screen and only Send sends, while a physical keyboard sends on Enter and starts a new line on Shift+Enter. Mention and skill lists open upward from the composer top in Chromium and WebKit, on desktop and touch screens, including the fixed-origin offset captured with the iPhone keyboard open; plain text opens no picker, and a tap or click still picks. Each composer folds its model, account, effort and usage into one settings menu below 544 pixels of its own width, also inside a wide window and after resizing back, and keeps all of them reachable.
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { settingsPath } from '#settings/file.ts'
import { editSettings } from '../setup/settings-file.ts'
import type { Page } from 'playwright-core'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const PHONE = {
  width: 390,
  height: 844,
}

const composerOf = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]').getByRole(
  'textbox',
  {
    name: 'Reply to Titan',
    exact: true,
  },
)

const mentionsOf = ({ page }: { page: Page }) => page.getByRole(
  'listbox',
  {
    name: 'Mention',
    exact: true,
  },
)

const skill = ({
  name,
  project,
}: {
  name: string
  project?: string
}) => `[@${name}](othrys-skill:${encodeURIComponent(JSON.stringify({
  name,
  project,
}))})`

test(
  'a composer without an account says so, takes no effort and starts no session',
  async () => {
    const settings = settingsPath()
    const scratchHome = dirname(settings)
    const original = readFileSync(
      settings,
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      settings,
      original,
    ))
    vi.stubEnv(
      'CLAUDE_CONFIG_DIR',
      join(
        scratchHome,
        'unconfigured-claude',
      ),
    )
    vi.stubEnv(
      'CODEX_HOME',
      join(
        scratchHome,
        'unconfigured-codex',
      ),
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    editSettings({
      change: ({ document }) => {
        document.accounts = {}
        document.global.titanDefaults = {}
        document.dispatch = {
          rules: {},
          default: [{ harness: 'claude' }],
        }
      },
    })
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const agentSettings = workspace.getByRole(
      'button',
      { name: /^Titan agent settings:.*No account/ },
    )
    await agentSettings.click()
    const menu = page.getByRole(
      'listbox',
      {
        name: 'Settings',
        exact: true,
      },
    )
    const effort = menu.getByRole(
      'option',
      { name: /^Effort:/ },
    )
    await effort.waitFor()
    expect(await effort.getAttribute('aria-disabled')).toBe('true')
    expect(await menu.getByRole(
      'option',
      { name: /^Permissions:/ },
    ).count()).toBe(0)
    const sessions = othrys.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)
    expect(sessions).toHaveLength(0)
  },
)

test(
  'the caret is drawn right after the last character typed when chips come before it, wide and at phone size',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const composer = composerOf({ page })
    await composer.fill([
      'please check',
      '[@Fix the slow starts](othrys-task:task-1)',
      'and run',
      skill({
        name: 'othrys-report-progress',
        project: 'othrys',
      }),
      'then the [@Review](othrys-column:review) column with',
      skill({ name: 'inscribe' }),
      'and [image: /tmp/shot.png] before we ship the whole thing to everybody waiting on it, then',
    ].join(' '))
    await page.keyboard.type(' something you know')

    const caretAfterLastLetter = () => composer.evaluate(field => {
      const caret = getSelection()!.getRangeAt(0).getBoundingClientRect()
      const texts = document.createTreeWalker(
        field,
        NodeFilter.SHOW_TEXT,
      )
      let text = texts.lastChild() as Text

      while (text.parentElement?.closest('[contenteditable=false]')) {
        text = texts.previousNode() as Text
      }

      const letter = document.createRange()
      letter.setStart(
        text,
        text.data.length - 1,
      )
      letter.setEnd(
        text,
        text.data.length,
      )
      const shown = letter.getBoundingClientRect()

      return {
        letter: letter.toString(),
        besideIt: Math.abs(caret.left - shown.right) < 1,
        sameLine: Math.abs(caret.top - shown.top) < 1 && Math.abs(caret.bottom - shown.bottom) < 1,
      }
    })
    const expected = {
      letter: 'w',
      besideIt: true,
      sameLine: true,
    }

    expect(await caretAfterLastLetter()).toEqual(expected)
    await page.setViewportSize(PHONE)
    expect(await caretAfterLastLetter()).toEqual(expected)
  },
)

test(
  'arrows step over a chip in one press each way, Shift+arrow selects it whole, Backspace, Delete or its × removes it even after typing before it, an @ right after a chip starts a mention that the next chip ends, and a / there starts a command',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const composer = composerOf({ page })

    const textAroundCaret = () => composer.evaluate(field => {
      const selection = getSelection()!

      const shown = ({
        node,
        offset,
      }: {
        node: Node
        offset: number
      }) => {
        const before = document.createRange()
        before.setStart(
          field,
          0,
        )
        before.setEnd(
          node,
          offset,
        )
        const copy = before.cloneContents()
        copy.querySelectorAll('[contenteditable=false]').forEach(chip => chip.replaceWith('#'))

        return copy.textContent
      }

      const all = shown({
        node: field,
        offset: field.childNodes.length,
      })
      const anchor = shown({
        node: selection.anchorNode!,
        offset: selection.anchorOffset,
      }).length
      const focus = shown({
        node: selection.focusNode!,
        offset: selection.focusOffset,
      }).length

      return anchor === focus
        ? `${all.slice(
          0,
          focus,
        )}|${all.slice(focus)}`
        : `${all.slice(
          0,
          anchor,
        )}[${all.slice(
          anchor,
          focus,
        )}]${all.slice(focus)}`
    })
    const steps: [string, string][] = []

    const press = async ({ key }: { key: string }) => {
      await composer.press(key)
      steps.push([
        key,
        await textAroundCaret(),
      ])
    }

    await composer.fill('ab [image: /tmp/shot.png] cd')
    await composer.press('Home')
    await composer.press('ArrowRight')
    await composer.press('ArrowRight')

    for (const key of [
      'ArrowRight',
      'ArrowRight',
      'ArrowLeft',
      'ArrowLeft',
      'ArrowRight',
      'Shift+ArrowRight',
      'Shift+ArrowLeft',
      'ArrowRight',
      'Backspace',
    ]) {
      await press({ key })
    }

    await composer.fill('ab [image: /tmp/shot.png] cd')
    await composer.press('Home')

    for (const key of [
      'ArrowRight',
      'ArrowRight',
      'ArrowRight',
      'Delete',
    ]) {
      await press({ key })
    }

    await composer.fill('ab [image: /tmp/shot.png] cd')
    await composer.press('Home')
    await page.keyboard.type('x')
    await composer.getByRole(
      'button',
      {
        name: 'Remove Image 1',
        exact: true,
      },
    ).click()
    steps.push([
      'Remove Image 1',
      await textAroundCaret(),
    ])

    await composer.fill('[@Review](othrys-column:review)[@Ideas](othrys-column:ideas) x [@Done](othrys-column:done)')
    await composer.press('Home')

    for (const key of [
      'ArrowRight',
      'ArrowRight',
      'End',
      'ArrowLeft',
      'Backspace',
    ]) {
      await press({ key })
    }

    expect(steps).toEqual([
      [
        'ArrowRight',
        'ab |# cd',
      ],
      [
        'ArrowRight',
        'ab #| cd',
      ],
      [
        'ArrowLeft',
        'ab |# cd',
      ],
      [
        'ArrowLeft',
        'ab| # cd',
      ],
      [
        'ArrowRight',
        'ab |# cd',
      ],
      [
        'Shift+ArrowRight',
        'ab [#] cd',
      ],
      [
        'Shift+ArrowLeft',
        'ab |# cd',
      ],
      [
        'ArrowRight',
        'ab #| cd',
      ],
      [
        'Backspace',
        'ab |cd',
      ],
      [
        'ArrowRight',
        'a|b # cd',
      ],
      [
        'ArrowRight',
        'ab| # cd',
      ],
      [
        'ArrowRight',
        'ab |# cd',
      ],
      [
        'Delete',
        'ab |cd',
      ],
      [
        'Remove Image 1',
        'xab |cd',
      ],
      [
        'ArrowRight',
        '#|# x #',
      ],
      [
        'ArrowRight',
        '##| x #',
      ],
      [
        'End',
        '## x #|',
      ],
      [
        'ArrowLeft',
        '## x |#',
      ],
      [
        'Backspace',
        '## x|#',
      ],
    ])

    const mentions = mentionsOf({ page })
    await composer.press('Home')
    await composer.press('ArrowRight')
    await page.keyboard.type('@')
    await mentions.waitFor()
    await composer.press('ArrowRight')
    await mentions.waitFor({ state: 'detached' })
    await page.keyboard.type('/')
    await page.getByRole(
      'listbox',
      {
        name: 'Skills and commands',
        exact: true,
      },
    ).waitFor()

    await composer.fill('ab [image: /tmp/shot.png] cd @')
    await mentions.waitFor()
    await composer.getByRole(
      'button',
      { name: 'Remove Image 1' },
    ).click()
    await mentions.waitFor({ state: 'detached' })
    expect(await composer.textContent()).toBe('ab cd @')
  },
)

test(
  'what the composer sends keeps every chip as its Markdown through copy, paste, cut, Undo, Redo and new lines; Undo reselects a cut, closes the @ picker, takes back a whole uploaded image and takes back only a mention added from the menu even after an edit the browser announced but never made; a word still in composition, as phone keyboards keep it, enables Send',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'Start the chat',
      reply: 'Ready.',
    })
    const session = await titan.chat({ text: 'Start the chat' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.context().grantPermissions([
      'clipboard-read',
      'clipboard-write',
    ])
    const composer = composerOf({ page })
    const mentions = mentionsOf({ page })

    await composer.click()
    await page.keyboard.type('hello')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('world @')
    await mentions.waitFor()

    for (let step = 0; step < 4; step++) {
      await page.keyboard.press('ControlOrMeta+z')
    }

    await mentions.waitFor({ state: 'detached' })
    expect(await composer.textContent()).toBe('')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    expect(await composer.textContent()).toBe('hello')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.press('ControlOrMeta+z')
    expect(await composer.textContent()).toBe('hello\n\n')

    await composer.evaluate(field => field.dispatchEvent(new InputEvent(
      'beforeinput',
      {
        inputType: 'formatBold',
        bubbles: true,
        cancelable: true,
      },
    )))
    await page.keyboard.press('ControlOrMeta+z')
    await page.locator('[data-titan-workspace][data-active=true] .titan-chat').getByRole(
      'button',
      {
        name: 'Add to message',
        exact: true,
      },
    )
      .click()
    await page.getByRole(
      'dialog',
      {
        name: 'Add to message',
        exact: true,
      },
    ).getByRole(
      'button',
      {
        name: 'Mention',
        exact: true,
      },
    )
      .click()
    await mentions.waitFor()
    await page.keyboard.press('ControlOrMeta+z')
    expect(await composer.textContent()).toBe('hello')

    await composer.evaluate(field => {
      const pasted = new DataTransfer()
      pasted.items.add(new File(
        ['image'],
        'shot.png',
        { type: 'image/png' },
      ))
      field.dispatchEvent(new ClipboardEvent(
        'paste',
        {
          clipboardData: pasted,
          bubbles: true,
          cancelable: true,
        },
      ))
    })
    await composer.locator('[data-source^="[image: "]:not([data-source*="/pending-image/"])').waitFor()
    await page.keyboard.press('ControlOrMeta+z')
    expect(await composer.locator('[contenteditable=false]').count()).toBe(0)

    await composer.fill('see [@Review](othrys-column:review) and [image: /tmp/shot.png]')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('ControlOrMeta+c')
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('ControlOrMeta+z')
    expect(await composer.locator('[contenteditable=false]').count()).toBe(2)
    await page.keyboard.press('Backspace')
    await page.keyboard.type(' then ')
    await page.keyboard.press('ControlOrMeta+v')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('last line')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('ControlOrMeta+x')
    expect(await composer.textContent()).toBe('')
    await page.keyboard.press('ControlOrMeta+z')
    expect(await composer.evaluate(() => getSelection()?.isCollapsed)).toBe(false)
    await page.keyboard.press('Enter')

    const sent = 'see [@Review](othrys-column:review) and then see [@Review](othrys-column:review) and [image: /tmp/shot.png]\nlast line'
    await until({
      what: 'the message with its chips as Markdown',
      check: () => session.received.some(heard => heard.includes(sent)),
    })

    const send = '[data-titan-workspace][data-active=true] [aria-label="Send reply"]'
    await page.locator(`${send}:disabled`).waitFor()
    await composer.click()
    const composed = 'still composing'
    const keyboard = await page.context().newCDPSession(page)
    await keyboard.send(
      'Input.imeSetComposition',
      {
        text: composed,
        selectionStart: composed.length,
        selectionEnd: composed.length,
      },
    )
    await page.locator(`${send}:enabled`).waitFor()
  },
)

for (const {
  engine,
  size,
  viewport,
} of [
    {
      engine: 'chromium',
      size: 'wide',
      viewport: {
        width: 1440,
        height: 900,
      },
    },
    {
      engine: 'webkit',
      size: 'phone',
      viewport: PHONE,
    },
  ] as const) {
  test(
    `${engine} ${size}: Enter starts a new line on a touch screen and only Send sends, while a physical keyboard sends on Enter and starts a new line on Shift+Enter`,
    async () => {
      for (const touch of [
        true,
        false,
      ]) {
        const titan = await othrys.titan()
        const session = await titan.chat({ text: 'Say something' })
        const page = await openTitan({
          port: othrys.port(),
          titanId: titan.id,
          engine,
          viewport,
          touch,
        })
        const composer = composerOf({ page })
        await composer.click()
        await page.keyboard.type('first')

        if (touch) {
          await page.keyboard.press('Enter')
          await page.keyboard.type('second')
          await page.locator('[data-titan-workspace][data-active=true] [aria-label="Send reply"]').tap()
        } else {
          await page.keyboard.press('Shift+Enter')
          await page.keyboard.type('second')
          await page.keyboard.press('Enter')
        }

        await until({
          what: 'both lines in one message',
          check: () => session.received.some(heard => heard.includes('first\nsecond')),
        })
      }
    },
  )
}

test(
  'a message waits for its image, and an image that cannot be uploaded says so and leaves the text',
  async () => {
    const titan = await othrys.titan()
    const upload = Promise.withResolvers<void>()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.route(
          '**/attachments',
          async route => {
            await upload.promise
            await route.fulfill({
              status: 507,
              json: { error: 'No space left for the image.' },
            })
          },
        )
      },
    })
    const composer = composerOf({ page })
    await composer.click()
    await page.keyboard.type('Look at this ')
    await composer.evaluate(field => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File(
        ['image'],
        'shot.png',
        { type: 'image/png' },
      ))
      field.dispatchEvent(new ClipboardEvent(
        'paste',
        {
          bubbles: true,
          cancelable: true,
          clipboardData,
        },
      ))
    })
    const waiting = composer.locator('[data-source*="/pending-image/"]')
    await waiting.waitFor()
    await page.keyboard.press('Enter')
    await page.getByText('Images are still loading. Send once they are in.').waitFor()
    expect(await composer.innerText()).toContain('Look at this')

    upload.resolve()
    await page.getByText('No space left for the image.').waitFor()
    await waiting.waitFor({ state: 'detached' })
    expect((await composer.innerText()).trim()).toBe('Look at this')
    await page.keyboard.press('Enter')
    await until({
      what: 'the text to reach Titan without the image',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(received => received.includes('Look at this'))),
    })
  },
)

test(
  'phone mention and skill pickers stay above the composer inside a shrinking visual viewport and still pick by touch',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
      viewport: PHONE,
      touch: true,
    })
    const composer = composerOf({ page })
    const device = await page.context().newCDPSession(page)

    for (const {
      prefix,
      label,
    } of [
        {
          prefix: '@',
          label: 'Mention',
        },
        {
          prefix: '/',
          label: 'Skills and commands',
        },
      ]) {
      await device.send(
        'Emulation.setPageScaleFactor',
        { pageScaleFactor: 1 },
      )
      await composer.fill(prefix)
      const suggestions = page.getByRole(
        'listbox',
        {
          name: label,
          exact: true,
        },
      )
      const picker = page.locator(':popover-open').filter({ has: suggestions })
      await picker.waitFor()
      await device.send(
        'Emulation.setPageScaleFactor',
        { pageScaleFactor: 2 },
      )
      await until({
        what: 'the picker above the composer and within the visible viewport',
        check: () => picker.evaluate(menu => {
          const shown = menu.getBoundingClientRect()
          const field = document.querySelector('[data-titan-workspace][data-active=true] [aria-label="Reply to Titan"]')
          const viewport = window.visualViewport

          if (!field || !viewport || viewport.height >= innerHeight) {
            return false
          }

          return shown.top >= viewport.offsetTop
            && shown.left >= viewport.offsetLeft
            && shown.bottom <= viewport.offsetTop + viewport.height
            && shown.right <= viewport.offsetLeft + viewport.width
            && shown.bottom <= field.getBoundingClientRect().top
        }),
      })
      await suggestions.getByRole('option').first()
        .tap()
      await suggestions.waitFor({ state: 'detached' })
      expect(await composer.locator('[contenteditable=false]').count()).toBe(1)
    }
  },
)

test(
  'a chat composer shows its focus shortcut until it has focus or typed text, in a narrow window too, and never on touch',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'hinted',
      harness: 'claude',
    })

    for (const [
      platform,
      label,
    ] of [
        [
          'MacIntel',
          '⌘L to focus',
        ],
        [
          'Win32',
          'Ctrl+L to focus',
        ],
      ]) {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        beforeLoad: async ({ page }) => {
          await page.addInitScript(`Object.defineProperty(navigator, 'platform', { get: () => '${platform}' })`)
        },
      })
      const composer = composerOf({ page })
      const hint = page.locator('[data-titan-workspace][data-active=true] .titan-chat').getByText(
        label,
        { exact: true },
      )
      await composer.waitFor()
      await composer.blur()
      await hint.waitFor()
      expect(await hint.getAttribute('aria-hidden')).toBe('true')
      await page.setViewportSize({
        width: 825,
        height: 900,
      })
      await composer.waitFor()
      await hint.waitFor()
      await page.setViewportSize({
        width: 1440,
        height: 900,
      })

      const modifier = platform === 'MacIntel' ? 'Meta' : 'Control'
      const otherModifier = platform === 'MacIntel' ? 'Control' : 'Meta'
      await page.keyboard.press(`${otherModifier}+l`)
      expect(await hint.isVisible()).toBe(true)
      await page.keyboard.press(`${modifier}+l`)
      expect(await composer.evaluate(field => field === document.activeElement)).toBe(true)
      await hint.waitFor({ state: 'hidden' })
      await composer.blur()
      await hint.waitFor()

      await composer.fill('Draft')
      await composer.blur()
      await hint.waitFor({ state: 'hidden' })

      await composer.fill('[@Fix the slow starts](othrys-task:task-1) [image: /tmp/shot.png] ')
      await composer.blur()
      await hint.waitFor()

      await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
        'Task hinted',
        { exact: true },
      )
        .click()
      await page.getByRole(
        'region',
        { name: 'Worker chat for Task hinted' },
      ).getByText(
        label,
        { exact: true },
      )
        .waitFor()
    }

    const touchPage = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1440,
        height: 900,
      },
      touch: true,
    })
    const touchComposer = composerOf({ page: touchPage })
    await touchComposer.waitFor()
    await touchComposer.blur()
    await touchPage.getByText(/^(⌘L|Ctrl\+L) to focus$/).waitFor({ state: 'hidden' })
  },
)

test(
  'mention and skill pickers open upward from the composer across browsers and keyboard layouts',
  async () => {
    const titan = await othrys.titan()

    for (let index = 0; index < 8; index++) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          `picker-${index}`,
          '--title',
          `Picker task ${index}`,
        ],
      })
    }

    const keyboardPan = 320

    for (const {
      engine,
      touch,
      viewport,
      pan,
    } of [
        {
          engine: 'webkit',
          touch: true,
          viewport: {
            width: 402,
            height: 362,
          },
          pan: keyboardPan,
        },
        {
          engine: 'chromium',
          touch: true,
          viewport: {
            width: 390,
            height: 400,
          },
          pan: 0,
        },
        {
          engine: 'chromium',
          touch: false,
          viewport: {
            width: 1440,
            height: 900,
          },
          pan: 0,
        },
      ] as const) {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        viewport,
        touch,
      })
      const composer = composerOf({ page })
      await composer.fill('plain text')
      expect(await page.getByRole(
        'listbox',
        { includeHidden: true },
      ).count()).toBe(0)

      if (pan) {
        // The iPhone trace puts fixed top:0 at client y=-320; headless WebKit has no software keyboard.
        await page.addStyleTag({ content: `.mention-menu { translate: 0 -${pan}px; }` })
        await page.evaluate(
          offset => {
            const viewport = window.visualViewport

            if (!viewport) {
              throw new Error('Keyboard pan requires a visual viewport')
            }

            Object.defineProperty(
              viewport,
              'offsetTop',
              {
                configurable: true,
                value: offset,
              },
            )
          },
          pan,
        )
      }

      for (const {
        prefix,
        label,
      } of [
          {
            prefix: '/',
            label: 'Skills and commands',
          },
          {
            prefix: '@',
            label: 'Mention',
          },
        ]) {
        await composer.fill(prefix)
        const list = page.getByRole(
          'listbox',
          {
            name: label,
            exact: true,
            includeHidden: true,
          },
        )
        const picker = page.locator(':popover-open').filter({ has: list })
        await list.getByRole('option').first()
          .waitFor()
        await nextFrames({
          page,
          count: 2,
        })
        const placement = await picker.evaluate(menu => {
          const frame = document.querySelector('[data-titan-workspace][data-active=true] [aria-label="Reply to Titan"]')?.closest('.composer')

          if (!frame) {
            throw new Error('Titan composer frame is missing')
          }

          const composer = frame.getBoundingClientRect()
          const panel = menu.getBoundingClientRect()

          return {
            composerTop: composer.top,
            gap: panel.bottom - composer.top,
            visibleTop: panel.top >= 0,
            withinWidth: panel.left >= 0 && panel.right <= innerWidth,
          }
        })
        const scenario = `${engine}, touch=${touch}, pan=${pan}, ${label}`
        expect(
          Math.abs(placement.gap),
          scenario,
        ).toBeLessThan(1)
        expect(
          placement.visibleTop,
          scenario,
        ).toBe(true)
        expect(
          placement.withinWidth,
          scenario,
        ).toBe(true)

        if (pan && prefix === '@') {
          for (const {
            offsetTop,
            state,
          } of [
              {
                offsetTop: pan + placement.composerTop - 1,
                state: 'hidden',
              },
              {
                offsetTop: pan,
                state: 'visible',
              },
            ] as const) {
            await page.evaluate(
              offset => {
                const viewport = window.visualViewport

                if (!viewport) {
                  throw new Error('Keyboard pan requires a visual viewport')
                }

                Object.defineProperty(
                  viewport,
                  'offsetTop',
                  { value: offset },
                )
                viewport.dispatchEvent(new Event('scroll'))
              },
              offsetTop,
            )
            await picker.waitFor({ state })
            expect(await picker.count()).toBe(1)
          }
        }

        if (touch) {
          expect(await picker.evaluate(menu => {
            const start = menu.scrollTop
            menu.scrollTop = menu.scrollHeight
            const scrolled = menu.scrollTop > start
            menu.scrollTop = start

            return scrolled
          })).toBe(true)
          await list.getByRole('option').first()
            .tap()
        } else {
          await list.getByRole('option').first()
            .click()
        }

        await list.waitFor({ state: 'detached' })
        expect(await composer.locator('[contenteditable=false]').count()).toBe(1)
      }
    }
  },
)

test(
  'each composer collapses by its own width and keeps model, account, effort and usage reachable',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'compact-controls',
      harness: 'claude',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
      'Task compact-controls',
      { exact: true },
    )
      .click()
    const chats = [
      page.locator('[data-titan-workspace][data-active=true] .titan-chat'),
      page.getByRole(
        'region',
        { name: 'Worker chat for Task compact-controls' },
      ),
    ]

    for (const theme of [
      'light',
      'dark',
    ]) {
      await page.evaluate(
        theme => {
          document.documentElement.setAttribute(
            'data-theme',
            theme,
          )
          document.documentElement.style.setProperty(
            '--text-chat',
            '22px',
          )
        },
        theme,
      )

      for (const chat of chats) {
        const composer = chat.locator('.composer')
        await composer.waitFor()

        for (const width of [
          360,
          800,
          360,
        ]) {
          await composer.evaluate(
            (
              element,
              width,
            ) => {
              element.style.width = `${width}px`
              element.style.maxWidth = 'none'
            },
            width,
          )
          await nextFrames({
            page,
            count: 2,
          })
          const compact = width === 360
          const pickers = composer.locator('.titan-agent-pickers')
          await expect.poll(() => pickers.getAttribute('data-compact')).toBe(compact ? 'true' : null)
          expect(await composer.locator('.usage-ring').isVisible()).toBe(!compact)
          const labels = pickers.locator('.account-model-label').filter({ visible: true })
          expect(await labels.count()).toBe(compact ? 0 : 1)

          if (!compact) {
            continue
          }

          const trigger = pickers.getByRole(
            'button',
            { name: /^(Titan agent settings|Worker agent):/ },
          )
          expect(await trigger.innerText()).toBe('')
          expect(await trigger.locator('svg').count()).toBe(2)
          await expect.poll(async () => {
            const attach = await composer.locator('.composer-add').boundingBox()
            const icon = await trigger.locator('svg').first()
              .boundingBox()

            if (!attach || !icon) {
              throw new Error('Composer controls are hidden')
            }

            return icon.x - (attach.x + attach.width)
          }).toBeLessThan(24)

          await trigger.click()
          const menu = page.getByRole(
            'listbox',
            {
              name: 'Settings',
              exact: true,
            },
          )
          await menu.getByText(
            'Plan limits',
            { exact: true },
          ).waitFor()
          await menu.getByRole(
            'button',
            { name: /^Effort/ },
          ).click()
          const effort = page.getByRole(
            'listbox',
            {
              name: 'Effort',
              exact: true,
            },
          )
          await effort.getByRole('option').first()
            .waitFor()
          await page.getByRole(
            'button',
            {
              name: 'Back',
              exact: true,
            },
          ).click()
          await menu.getByRole(
            'button',
            { name: /^Model/ },
          ).click()
          await page.getByRole(
            'listbox',
            {
              name: 'Providers',
              exact: true,
            },
          ).getByRole(
            'button',
            { name: /Claude/ },
          )
            .click()
          await page.getByRole(
            'listbox',
            {
              name: 'Claude Code accounts',
              exact: true,
            },
          ).getByRole('option')
            .first()
            .getByRole('button')
            .click()
          await page.getByRole(
            'listbox',
            {
              name: 'Models',
              exact: true,
            },
          ).getByRole('option')
            .first()
            .waitFor()
          await page.keyboard.press('Escape')
        }
      }
    }
  },
)
