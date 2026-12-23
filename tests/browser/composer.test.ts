import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { settingsPath } from '#settings/file.ts'
import { editSettings } from '../setup/settings-file.ts'
import type { Page } from 'playwright-core'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { nextFrames, openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const PHONE = {
  width: 390,
  height: 844,
}

// The app's --breakpoint-phone: narrower windows get the phone layout.
const PHONE_SWITCH = 900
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
  'an account-free composer keeps its effort icon before a model is available',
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
          workers: {},
          projects: {},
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
    const effort = workspace.getByRole(
      'combobox',
      {
        name: 'Effort',
        exact: true,
      },
    )
    const permissions = workspace.getByRole(
      'combobox',
      {
        name: 'Permissions',
        exact: true,
      },
    )
    await workspace.getByText(
      'No account',
      { exact: true },
    ).waitFor()
    await effort.waitFor()
    expect(await effort.isDisabled()).toBe(true)
    expect(await effort.textContent()).toBe('Effort')
    expect(await effort.locator('[data-icon="effort-high"]').isVisible()).toBe(true)
    expect(await permissions.count()).toBe(0)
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

for (const engine of [
  'chromium',
  'webkit',
] as const) {
  for (const [
    size,
    viewport,
  ] of [
      [
        'wide',
        {
          width: 1440,
          height: 900,
        },
      ],
      [
        'phone',
        PHONE,
      ],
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
}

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
  'drafts use the full width in both chats and empty placeholders leave room for the focus hint',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'full-width',
      harness: 'claude',
    })
    const task = await titan.task({ key: 'full-width' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await composerOf({ page }).waitFor()
    await page.evaluate(
      ({
        titanId,
        taskId,
      }) => {
        const installation = document.querySelector('meta[name=othrys-installation]')?.getAttribute('content')

        for (const key of [
          `othrys:${titanId}:comments`,
          `${location.origin}:${installation}:${titanId}:${taskId}:comments`,
        ]) {
          localStorage.setItem(
            `${key}:%24titan:hint-note`,
            JSON.stringify({
              id: 'hint-note',
              messageId: 'hint-message',
              block: 0,
              offset: 0,
              quote: 'A quoted passage',
              text: 'Keep this comment',
            }),
          )
        }
      },
      {
        titanId: titan.id,
        taskId: task.id,
      },
    )
    await page.reload()

    for (const label of [
      'Reply to Titan',
      'Message worker',
    ]) {
      if (label === 'Message worker') {
        await page.setViewportSize({
          width: 1440,
          height: 900,
        })
        await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
          'Task full-width',
          { exact: true },
        )
          .click()
      }

      for (const width of [
        1440,
        825,
        390,
      ]) {
        await page.setViewportSize({
          width,
          height: 900,
        })

        // Below the phone switch an open card fills the screen with its chat behind the Chat tab.
        if (label === 'Message worker' && width < PHONE_SWITCH) {
          await page.locator('[data-floating-card]').getByRole(
            'tab',
            {
              name: 'Chat',
              exact: true,
            },
          )
            .click()
        }

        const composer = page.locator('[data-titan-workspace][data-active=true]').getByRole(
          'textbox',
          {
            name: label,
            exact: true,
          },
        )
        await composer.fill('')
        await composer.blur()
        await composer.locator('..').locator('.composer-hint')
          .waitFor()
        await composer.locator('xpath=ancestor::form').getByRole(
          'button',
          {
            name: 'Comments · 1',
            exact: true,
          },
        )
          .waitFor()
        const anchored = await composer.evaluate(field => {
          const hint = field.parentElement?.querySelector('.composer-hint')
          const box = field.closest('.composer')
          const pill = box?.querySelector('.composer-comments')

          if (!hint || !box || !pill) {
            return false
          }

          const corner = hint.getBoundingClientRect()
          const bounds = box.getBoundingClientRect()

          return corner.top >= bounds.top && corner.top - bounds.top < 16
            && corner.right <= bounds.right && bounds.right - corner.right < 16
        })
        expect(
          anchored,
          `${label} with a comment at ${width}px`,
        ).toBe(true)
        const placeholderFits = await composer.evaluate(field => {
          const placeholder = getComputedStyle(
            field,
            '::before',
          )
          const hint = field.parentElement?.querySelector('.composer-hint')

          if (!hint) {
            return false
          }

          const right = field.getBoundingClientRect().right - parseFloat(placeholder.right)

          return placeholder.content !== 'none'
            && parseFloat(placeholder.width) > 0
            && right <= hint.getBoundingClientRect().left
        })
        expect(
          placeholderFits,
          `${label} at ${width}px`,
        ).toBe(true)
        const word = 'word '
        await composer.fill(word.repeat(80).trim())
        const wrapsAtRightEdge = await composer.evaluate(
          (
            field,
            wordLength,
          ) => {
            const draft = field.firstChild

            if (!(draft instanceof Text)) {
              return false
            }

            const text = document.createRange()
            text.selectNodeContents(field)
            const textBounds = text.getBoundingClientRect()
            text.setStart(
              draft,
              0,
            )
            text.setEnd(
              draft,
              wordLength,
            )
            const wordBounds = text.getBoundingClientRect()
            const fieldBounds = field.getBoundingClientRect()
            const leftInset = textBounds.left - fieldBounds.left
            const rightInset = fieldBounds.right - textBounds.right
            const spansMultipleLines = textBounds.height > wordBounds.height

            const reachesRightEdge = rightInset >= 0 && rightInset <= leftInset + wordBounds.width

            return spansMultipleLines && reachesRightEdge
          },
          word.length,
        )
        expect(
          wrapsAtRightEdge,
          `${label} at ${width}px`,
        ).toBe(true)
      }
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
          engine: 'webkit',
          touch: false,
          viewport: {
            width: 1440,
            height: 900,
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
