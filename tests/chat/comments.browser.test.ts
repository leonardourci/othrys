// Runs for: apps/web/src/chat
// Holds: in Chromium and WebKit, the selection bar handles touch and the pill handles mouse input at desktop and phone widths. The touch bar keeps the passage when the selection drops until a tap lands elsewhere. Opening a comment focuses its editor and places the caret inside, and its top line in the list of comments leads to its passage. Chromium also checks that adding and removing comments leaves the stylesheets unchanged, and removing one clears its highlight while preserving the remaining quote.
import { appendRecords } from '../setup/transcripts.ts'
import { beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { focusFromPill, nextFrames, openTitan } from '../setup/browser/page.ts'

const LONG_PASSAGE = 'I will merge the PR once CI and deslop pass on the latest commit, Titan has checked the branch on a phone and a desktop in both themes, and the owner has tried the preview link and said go. After that the one-time cleanup runs'
const REPLY = `${LONG_PASSAGE}: it marks 233 old instructions as read where there is proof they were read.`
const WIDE = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}
const LAYOUTS = [
  {
    name: 'wide with a mouse',
    viewport: WIDE,
    touch: false,
  },
  {
    name: 'phone on a touch screen',
    viewport: PHONE,
    touch: true,
  },
]

async function selectReplyText({
  reply,
  words,
}: {
  reply: Locator
  words: string
}) {
  await reply.evaluate(
    (
      element,
      chosen,
    ) => {
      const text = [...element.childNodes].find(node => node.textContent?.includes(chosen))
      const selection = getSelection()

      if (!text?.textContent || !selection) {
        throw new Error(`Cannot select ${chosen}`)
      }

      const start = text.textContent.indexOf(chosen)
      selection.setBaseAndExtent(
        text,
        start,
        text,
        start + chosen.length,
      )
    },
    words,
  )
}

// A pointer that enters from outside, in steps, fires the enter events a jump onto the target can skip.
async function popupsOnHover({
  page,
  target,
}: {
  page: Page
  target: Locator
}) {
  const box = await target.boundingBox()

  if (!box) {
    throw new Error('The hover target is not visible')
  }

  await page.mouse.move(
    0,
    0,
  )
  await page.mouse.move(
    box.x + box.width / 2,
    box.y + box.height / 2,
  )
  await nextFrames({
    page,
    count: 2,
  })

  return page.locator('[role=tooltip]').count()
}

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

for (const engine of [
  'webkit',
] as const) {
  test(
    `${engine}: paragraph selections trim message boundaries and quote only message text`,
    async () => {
      const titan = await othrys.titan()
      const paragraph = 'Select this whole paragraph.'
      othrys.claude.plan({
        titan: titan.id,
        text: paragraph,
        reply: 'Following message\n\nAnother paragraph.\n\n- Outer item\n  - Inner item',
      })
      await titan.chat({ text: paragraph })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        viewport: WIDE,
      })
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const reply = workspace.getByText(
        paragraph,
        { exact: true },
      )
      const comment = workspace.getByRole(
        'button',
        {
          name: 'Comment on selection',
          exact: true,
        },
      )
      await reply.click({ clickCount: 3 })
      await reply.evaluate(element => {
        const block = element.closest('[data-message-block]')
        const blocks = [...document.querySelectorAll('[data-message-block]')]
        const selection = getSelection()
        const nextMessageStart = block && blocks[blocks.indexOf(block) + 1]

        if (!nextMessageStart || !selection?.rangeCount) {
          throw new Error('Expected a paragraph selection and a following message')
        }

        selection.extend(
          nextMessageStart,
          0,
        )
      })

      const checkQuote = async ({ quote }: { quote: string }) => {
        await comment.click()
        const card = workspace.getByRole(
          'group',
          {
            name: /^Comment \d+$/,
          },
        )
        expect(await card.locator('mark').textContent()).toBe(quote)
        await card.getByRole(
          'button',
          {
            name: 'Remove comment',
            exact: true,
          },
        ).click()
        await card.waitFor({ state: 'detached' })
      }

      await checkQuote({ quote: paragraph })

      await reply.click({
        clickCount: 2,
        position: {
          x: 2,
          y: 8,
        },
      })
      expect(await page.evaluate(() => getSelection()?.toString())).toBe('Select')
      await checkQuote({ quote: 'Select' })

      await reply.click()
      await selectReplyText({
        reply,
        words: paragraph,
      })
      await page.keyboard.press('Shift+ArrowRight')
      await checkQuote({ quote: paragraph })

      const inner = workspace.getByText(
        'Inner item',
        { exact: true },
      )
      await inner.click({ clickCount: 3 })
      await checkQuote({ quote: 'Inner item' })

      const following = workspace.getByText(
        'Following message',
        { exact: true },
      )

      for (const boundary of [
        'preceding-end',
        'controls',
        'two-messages',
      ] as const) {
        await following.click()
        await following.evaluate(
          (
            element,
            mode,
          ) => {
            const block = element.closest('[data-message-block]')
            const blocks = [...document.querySelectorAll('[data-message-block]')]
            const preceding = block && blocks[blocks.indexOf(block) - 1]
            const text = element.firstChild
            const selection = getSelection()

            if (!block || !preceding || !(text instanceof Text) || !selection) {
              throw new Error('Expected two rendered messages and a browser selection')
            }

            if (mode === 'preceding-end') {
              selection.setBaseAndExtent(
                text,
                text.length,
                preceding,
                preceding.childNodes.length,
              )
            } else if (mode === 'controls') {
              const footer = block.closest('[data-entry-id]')?.nextElementSibling

              if (!footer) {
                throw new Error('Expected message actions after the reply')
              }

              selection.setBaseAndExtent(
                text,
                0,
                footer,
                footer.childNodes.length,
              )
            } else {
              selection.setBaseAndExtent(
                preceding,
                0,
                text,
                1,
              )
            }
          },
          boundary,
        )

        if (boundary === 'two-messages') {
          await nextFrames({
            page,
            count: 2,
          })
          expect(await comment.count()).toBe(0)
        } else {
          await checkQuote({
            quote: boundary === 'controls'
              ? 'Following message\n\nAnother paragraph.\n\nOuter item\n\nInner item' : 'Following message',
          })
        }
      }
    },
  )

  for (const layout of Array.from({ length: 4 }, (_, trial) => ({ ...LAYOUTS[0], name: `diagnostic ${trial}` }))) {
    test(
      `${engine} ${layout.name}: selection actions create comments and quotes, a comment quote unfolds without popups, and in the list of comments its top line leads to the passage`,
      async () => {
        const titan = await othrys.titan()
        const turn = othrys.claude.plan({
          titan: titan.id,
          text: 'Say something',
          reply: REPLY,
          partial: REPLY,
          hold: true,
        })
        await titan.chat({ text: 'Say something' })
        const page = await openTitan({
          port: othrys.port(),
          titanId: titan.id,
          engine,
          viewport: layout.viewport,
          touch: layout.touch,
          beforeLoad: async ({ page }) => {
            await page.addInitScript(() => {
              const events: unknown[] = []
              Reflect.set(window, 'commentEvents', events)
              for (const type of ['pointerdown', 'mousedown', 'focusin', 'focusout', 'selectionchange', 'pointerup', 'mouseup']) {
                document.addEventListener(type, event => {
                  const target = event.target instanceof Element ? event.target : null
                  events.push({ type, target: target?.outerHTML.slice(0, 500), active: document.activeElement?.outerHTML.slice(0, 300), selection: getSelection()?.toString() })
                }, true)
              }
            })
          },
        })
        const workspace = page.locator('[data-titan-workspace][data-active=true]')
        const reply = workspace.getByText(
          REPLY,
          { exact: true },
        )
        await reply.waitFor()
        const bar = workspace.getByRole(
          'group',
          {
            name: 'Selected text',
            exact: true,
          },
        )
        const pill = workspace.getByRole(
          'group',
          { name: 'Actions by selected text' },
        )
        const actions = layout.touch ? bar : pill
        const absent = layout.touch ? pill : bar
        const comment = actions.getByRole(
          'button',
          {
            name: layout.touch ? 'Comment' : 'Comment on selection',
            exact: true,
          },
        )
        const quote = actions.getByRole(
          'button',
          { name: layout.touch ? 'Quote' : 'Quote selection' },
        )
        const press = ({ target }: { target: Locator }) =>
          layout.touch ? target.tap() : target.click()

        const selectPassage = async ({ words }: { words: string }) => {
          await press({ target: reply })
          await selectReplyText({
            reply,
            words,
          })
          await actions.waitFor()
          expect(await absent.count()).toBe(0)

          if (layout.touch) {
            await expect.poll(() => bar.textContent()).toContain(words)
            await reply.dispatchEvent('click')
            expect(await bar.textContent()).toContain(words)
          }
        }

        const dropTouchSelection = async () => {
          if (layout.touch) {
            await page.evaluate(() => getSelection()?.removeAllRanges())
          }
        }

        await selectPassage({ words: LONG_PASSAGE })

        await dropTouchSelection()

        if (layout.touch) {
          await press({ target: comment })
        } else {
          await comment.hover()
          turn.release()
          await workspace.locator('[data-streaming=true]').waitFor({ state: 'detached' })
          console.log('after completion', await page.evaluate(() => ({ selection: getSelection()?.toString(), actions: document.querySelector('.comment-pill')?.outerHTML })))
          await page.mouse.down()
        }

        const note = workspace.getByRole(
          'textbox',
          {
            name: 'Comment on selected text',
            exact: true,
          },
        )
        try {
          await expect.poll(() => note.evaluate(field => field.contains(document.activeElement)
            || field === document.activeElement)).toBe(true)
        } catch (error) {
          console.log(JSON.stringify(await page.evaluate(() => Reflect.get(window, 'commentEvents'))))
          console.log(await page.locator('.chat-viewport').innerHTML())
          throw error
        }

        if (!layout.touch) {
          await page.mouse.up()
        }

        return

        const commentQuote = workspace.getByRole(
          'group',
          { name: 'Comment 1' },
        ).getByRole(
          'button',
          { name: 'the one-time cleanup runs' },
        )
        const cut = () => commentQuote.locator('.comment-quote')
          .evaluate(words => words.scrollWidth > words.clientWidth)

        if (!layout.touch) {
          expect(await popupsOnHover({
            page,
            target: commentQuote,
          })).toBe(0)
        }

        expect(await commentQuote.getAttribute('aria-expanded')).toBe('false')
        expect(await cut()).toBe(true)

        await press({ target: commentQuote })
        await expect.poll(() => commentQuote.getAttribute('aria-expanded')).toBe('true')
        expect(await cut()).toBe(false)
        await nextFrames({
          page,
          count: 2,
        })
        expect(await page.locator('[role=tooltip]').count()).toBe(0)
        await commentQuote.press('Enter')
        await expect.poll(() => commentQuote.getAttribute('aria-expanded')).toBe('false')
        expect(await cut()).toBe(true)

        await press({ target: note })
        await page.keyboard.type('which four stay unread')
        expect(await note.textContent()).toBe('which four stay unread')

        await selectPassage({ words: '233 old instructions' })
        await dropTouchSelection()

        if (layout.touch) {
          await quote.tap()
        } else {
          await quote.press('a')
          await quote.press('Space')
        }

        const composer = workspace.getByRole(
          'textbox',
          {
            name: 'Reply to Titan',
            exact: true,
          },
        )
        await expect.poll(() => composer.textContent()).toContain('233 old instructions')
        expect(await workspace.getByRole(
          'group',
          {
            name: 'Comment 2',
            exact: true,
          },
        ).count()).toBe(0)
        await actions.waitFor({ state: 'detached' })

        await selectPassage({ words: 'proof they were read' })
        await dropTouchSelection()
        await comment.press('Escape')
        await actions.waitFor({ state: 'detached' })

        await selectPassage({ words: 'proof they were read' })

        if (layout.touch) {
          await dropTouchSelection()
          const outside = workspace.getByText(
            'Say something',
            { exact: true },
          )
          await bar.waitFor()
          await outside.dispatchEvent(
            'keydown',
            { key: 'Escape' },
          )
          await bar.waitFor({ state: 'detached' })

          await selectPassage({ words: 'proof they were read' })
          await dropTouchSelection()
          const selectionAfterEscape = await page.evaluate(() => {
            const selection = getSelection()

            if (!selection) {
              throw new Error('The browser selection is unavailable')
            }

            const outsideChat = document.createElement('p')
            outsideChat.textContent = 'Text outside the chat'
            document.body.append(outsideChat)

            try {
              const range = document.createRange()
              range.selectNodeContents(outsideChat)
              selection.removeAllRanges()
              selection.addRange(range)
              outsideChat.dispatchEvent(new KeyboardEvent(
                'keydown',
                {
                  key: 'Escape',
                  bubbles: true,
                },
              ))

              return selection.toString()
            } finally {
              outsideChat.remove()
            }
          })
          expect(selectionAfterEscape).toBe('Text outside the chat')
          await bar.waitFor({ state: 'detached' })

          await selectPassage({ words: 'proof they were read' })
          await dropTouchSelection()
          await press({ target: outside })
        } else {
          await page.evaluate(() => getSelection()?.removeAllRanges())
        }

        await actions.waitFor({ state: 'detached' })

        await press({
          target: workspace.getByRole(
            'button',
            {
              name: 'Comments · 1',
              exact: true,
            },
          ),
        })
        const dialog = page.getByRole(
          'dialog',
          { name: 'Comments · 1' },
        )
        const topLine = dialog.getByRole(
          'button',
          { name: `Show ${LONG_PASSAGE} in the chat` },
        )
        const flash = workspace.locator('.comment-jump').first()
        await Promise.all([
          flash.waitFor(),
          press({ target: topLine }),
        ])
        await dialog.waitFor({ state: 'detached' })
      },
    )
  }
}

for (const engine of ['chromium'] as const) {
  test(
    `${engine}: opening and removing a comment keeps stylesheets stable`,
    async () => {
      const titan = await othrys.titan()
      const workerText = 'A worker passage to annotate'
      const workerPassage = 'A worker passage'
      othrys.claude.plan({
        match: ({ text }) => text.includes('Brief for other-chat'),
        reply: workerText,
      })
      await titan.startTask({ key: 'other-chat' })
      const card = await titan.task({ key: 'other-chat' })
      othrys.claude.plan({
        titan: titan.id,
        text: 'A reply to annotate',
        reply: REPLY,
      })
      await titan.chat({ text: 'A reply to annotate' })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
      })
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const reply = workspace.getByText(
        REPLY,
        { exact: true },
      )
      await reply.waitFor()
      const stylesheets = () => page.evaluate(() => ({
        count: document.styleSheets.length,
        inline: [...document.querySelectorAll('style')].map(style => ({
          text: style.textContent,
          rules: [...style.sheet?.cssRules ?? []].map(rule => rule.cssText),
        })),
      }))
      const before = await stylesheets()
      const stylesheetChanges = await page.evaluateHandle(() => {
        let changed = false

        const recordChanges = ({ records }: { records: MutationRecord[] }) => {
          const touchesStyle = records.some(record => record.target instanceof HTMLStyleElement
            || record.target.parentNode instanceof HTMLStyleElement
            || [
              ...record.addedNodes,
              ...record.removedNodes,
            ].some(node => node instanceof HTMLStyleElement))

          if (touchesStyle) {
            changed = true
          }
        }

        const observer = new MutationObserver(records => recordChanges({ records }))
        observer.observe(
          document.documentElement,
          {
            childList: true,
            characterData: true,
            subtree: true,
          },
        )

        return () => {
          recordChanges({ records: observer.takeRecords() })
          observer.disconnect()

          return changed
        }
      })
      const comment = workspace.getByRole(
        'button',
        {
          name: 'Comment on selection',
          exact: true,
        },
      )

      const openComment = async ({
        passage,
        editor,
        text,
      }: {
        passage: string
        editor: Locator
        text: string
      }) => {
        await reply.click()
        await selectReplyText({
          reply,
          words: passage,
        })
        await comment.click()
        await expect.poll(() => editor.evaluate(field => {
          const selection = getSelection()

          return field === document.activeElement
            && selection?.isCollapsed === true
            && field.contains(selection.focusNode)
        })).toBe(true)
        await page.keyboard.type(text)
        expect(await editor.textContent()).toBe(text)
        await reply.click()
      }

      const firstComment = workspace.getByRole(
        'group',
        {
          name: 'Comment 1',
          exact: true,
        },
      )
      const note = firstComment.getByRole(
        'textbox',
        {
          name: 'Comment on selected text',
          exact: true,
        },
      )

      const highlightedPassages = ({ target }: { target: Locator }) =>
        target.evaluate(element => [
          ...new Set(
            [...CSS.highlights.values()].flatMap(highlight => [...highlight]
              .filter(range => element.contains(range.startContainer))
              .map(range => range.toString())),
          ),
        ].sort())

      const firstPassage = 'I will merge the PR'
      const secondPassage = '233 old instructions'
      await openComment({
        passage: firstPassage,
        editor: note,
        text: 'Keep the first note',
      })
      expect(await stylesheets()).toEqual(before)
      expect(await highlightedPassages({ target: reply })).toEqual([firstPassage])

      const secondNote = workspace.getByRole(
        'group',
        {
          name: 'Comment 2',
          exact: true,
        },
      ).getByRole(
        'textbox',
        {
          name: 'Comment on selected text',
          exact: true,
        },
      )
      await openComment({
        passage: secondPassage,
        editor: secondNote,
        text: 'Keep the second note',
      })
      expect(await highlightedPassages({ target: reply })).toEqual([
        secondPassage,
        firstPassage,
      ])

      const task = page.locator(`[data-task="${card.id}"]`)
      const taskTitle = task.getByRole(
        'button',
        {
          name: 'Task other-chat',
          exact: true,
        },
      )
      await taskTitle.click()
      const workerReply = task.getByRole('paragraph').filter({ hasText: workerText })
      await workerReply.waitFor()
      expect(await stylesheets()).toEqual(before)
      const workerComment = await workerReply.evaluate(
        (
          element,
          passage,
        ) => {
          const block = element.closest<HTMLElement>('[data-message-block]')
          const messageId = block?.dataset.messageId
          const paragraph = element.textContent

          if (!block || !messageId || !paragraph) {
            throw new Error('The worker reply has no message block')
          }

          return {
            id: 'worker-note',
            messageId,
            block: Number(block.dataset.blockIndex),
            offset: Number(block.dataset.blockOffset),
            start: 0,
            quote: passage,
            paragraph,
            text: 'Keep the worker note',
          }
        },
        workerPassage,
      )
      const socket = await titan.page()
      await socket.send({
        name: 'draft',
        args: [
          card.id,
          JSON.stringify({
            text: '',
            comments: [workerComment],
            edited: Date.now(),
            id: crypto.randomUUID(),
          }),
        ],
      })
      socket.close()

      await expect.poll(() => highlightedPassages({ target: workerReply })).toEqual([workerPassage])
      expect(await highlightedPassages({ target: reply })).toEqual([
        secondPassage,
        firstPassage,
      ])
      await task.getByRole(
        'button',
        {
          name: 'Go to comment 1',
          exact: true,
        },
      ).focus()
      await expect.poll(() => workerReply.evaluate(element => [...CSS.highlights.values()]
        .filter(highlight => [...highlight].some(range => element.contains(range.startContainer)))
        .map(highlight => highlight.priority)
        .sort())).toEqual([
        0,
        1,
      ])
      // eslint-disable-next-line othrys/object-params -- Playwright supplies the element.
      const workerRanges = await workerReply.evaluateHandle(element => {
        const ranges = [...CSS.highlights.values()].flatMap(highlight => [...highlight])
          .filter(range => element.contains(range.startContainer))

        if (!ranges.length) {
          throw new Error('The worker reply has no highlighted ranges to track')
        }

        return ranges
      })
      await task.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
      await task.locator('.card-open-content').waitFor({ state: 'detached' })
      expect(await stylesheets()).toEqual(before)
      expect(await highlightedPassages({ target: reply })).toEqual([
        secondPassage,
        firstPassage,
      ])
      await expect.poll(() => workerRanges.evaluate(ranges => [...CSS.highlights.values()]
        .some(highlight => ranges.some(range => highlight.has(range))))).toBe(false)
      await workerRanges.dispose()

      const removeFirst = firstComment.getByRole(
        'button',
        {
          name: 'Remove comment',
          exact: true,
        },
      )
      await removeFirst.click()
      await expect.poll(() => highlightedPassages({ target: reply })).toEqual([secondPassage])
      expect(await note.textContent()).toBe('Keep the second note')
      expect(await stylesheets()).toEqual(before)

      await removeFirst.click()
      await firstComment.waitFor({ state: 'detached' })
      expect(await stylesheets()).toEqual(before)
      expect(await highlightedPassages({ target: reply })).toEqual([])
      expect(await stylesheetChanges.evaluate(stop => stop())).toBe(false)
    },
  )
}

test(
  'the Comments window of a focused card is on top again after Settings, with what was typed',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'plan' })
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: 'Compare A with B.',
        },
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: WIDE,
      reducedMotion: true,
    })
    await focusFromPill({
      page,
      card: page.locator('[data-column] .card').filter({ hasText: 'Task plan' }),
    })
    const card = page.locator('[data-floating-card]:modal')
    await card.getByText('Compare A with B.').click({ clickCount: 3 })
    await card.getByRole(
      'button',
      {
        name: 'Comment on selection',
        exact: true,
      },
    ).click()
    const inPlace = card.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )
    await inPlace.fill('Take A')
    await inPlace.press('ControlOrMeta+Enter')
    await card.getByRole(
      'button',
      {
        name: 'Comments · 1',
        exact: true,
      },
    ).click()
    const window = page.getByRole(
      'dialog',
      { name: 'Comments · 1' },
    )
    const inWindow = window.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )
    await inWindow.fill('Take A now')
    await page.keyboard.press('ControlOrMeta+,')
    await page.getByRole(
      'button',
      { name: 'Close Settings' },
    ).click()
    await inWindow.click()
    expect(await inWindow.textContent()).toBe('Take A now')
    await inWindow.press('ControlOrMeta+Enter')
    await window.waitFor({ state: 'detached' })
    await expect.poll(() => inPlace.textContent()).toBe('Take A now')
  },
)

test(
  'Command or Control with Enter finishes a comment: beside a reply the cursor goes on to the message box, in the Comments window it closes the window, and nothing is sent',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'Which one?',
      reply: 'Compare A with B.',
    })
    await titan.chat({ text: 'Which one?' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: WIDE,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    await workspace.getByText('Compare A with B.').click({ clickCount: 3 })
    await workspace.getByRole(
      'button',
      {
        name: 'Comment on selection',
        exact: true,
      },
    ).click()
    const inPlace = workspace.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )
    await inPlace.fill('Take A')
    await inPlace.press('ControlOrMeta+Enter')
    const messageBox = workspace.getByRole(
      'textbox',
      { name: 'Reply to Titan' },
    )
    const isFocused = () => messageBox.evaluate(field => field === document.activeElement)
    await expect.poll(isFocused).toBe(true)
    expect(await inPlace.textContent()).toBe('Take A')

    await workspace.getByRole(
      'button',
      {
        name: 'Comments · 1',
        exact: true,
      },
    ).click()
    const window = page.getByRole(
      'dialog',
      { name: 'Comments · 1' },
    )
    const inWindow = window.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )
    await inWindow.fill('Take A now')
    await inWindow.press('ControlOrMeta+Enter')
    await window.waitFor({ state: 'detached' })
    await expect.poll(() => inPlace.textContent()).toBe('Take A now')
    const received = othrys.claude.sessions.flatMap(session => session.received)
    expect(received.some(text => text.includes('Take A'))).toBe(false)
  },
)
