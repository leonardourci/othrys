// Runs for: apps/web/src/chat
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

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
      {
        name: 'Comment on selection',
        exact: true,
      },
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
          const textNodes = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
          )
          let node = textNodes.nextNode()

          while (node && !node.textContent?.includes(words)) {
            node = textNodes.nextNode()
          }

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

    const markers = page.getByRole(
      'button',
      { name: /^Go to comment [12]$/ },
    )
    const topMarker = () => markers.evaluateAll(({
      0: first,
      1: second,
    }) => {
      if (!first || !second) {
        return null
      }

      const firstBox = first.getBoundingClientRect()
      const secondBox = second.getBoundingClientRect()
      const hits = document.elementsFromPoint(
        (firstBox.left + firstBox.right + secondBox.left + secondBox.right) / 4,
        firstBox.top + firstBox.height / 2,
      )

      if (!hits.includes(first) || !hits.includes(second)) {
        return null
      }

      return hits[0]?.closest('button')?.getAttribute('aria-label')
    })

    await notes.first().focus()
    await expect.poll(topMarker).toBe('Go to comment 1')
    await notes.last().focus()
    await expect.poll(topMarker).toBe('Go to comment 2')
  },
)
