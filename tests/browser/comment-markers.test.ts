import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'The active comment stays on top when two markers overlap',
  async () => {
    const titan = await othrys.titan()
    const text = 'Review this line'
    const reply = 'Check these amounts'
    othrys.claude.plan({
      titan: titan.id,
      text,
      reply,
    })
    await titan.chat({ text })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const paragraph = page.getByRole('paragraph').filter({ hasText: reply })
      .first()
    const add = page.getByRole(
      'button',
      { name: 'Comment on selection' },
    )
    const notes = page.getByRole(
      'textbox',
      { name: 'Comment on selected text' },
    )

    const passages = [
      reply,
      'these amounts',
    ]

    for (const [
      index,
      passage,
    ] of passages.entries()) {
      await paragraph.click()
      await paragraph.evaluate(
        (
          element,
          words,
        ) => {
          const node = [...element.childNodes].find(child => child.textContent?.includes(words))

          if (!node?.textContent) {
            throw new Error(`Cannot select ${words}`)
          }

          const start = node.textContent.indexOf(words)
          getSelection()?.setBaseAndExtent(
            node,
            start,
            node,
            start + words.length,
          )
        },
        passage,
      )
      await add.click()
      await notes.nth(index).fill(`Review ${passage}`)
    }

    await notes.first().focus()
    const first = page.getByRole(
      'button',
      { name: 'Go to comment 1' },
    )
    await expect.poll(() => first.evaluate(marker => {
      const box = marker.getBoundingClientRect()
      const buttons = document.elementsFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      ).filter(element => element.matches('button'))

      return buttons.length === 2 && buttons[0] === marker
    })).toBe(true)
  },
)
