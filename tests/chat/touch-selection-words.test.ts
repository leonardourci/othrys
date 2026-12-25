// Runs for: apps/web/src/chat, apps/web/src/shared, apps/web/src/tasks, apps/web/src/titan
import { expect, test } from 'vitest'
import { lineBoxes, nearestWord, relocate, wordSpans, type Word } from '../../apps/web/src/chat/touch-words.ts'

const word = ({
  at,
  left,
  top,
}: {
  at: number
  left: number
  top: number
}): Word => ({
  node: undefined as unknown as Text,
  start: at,
  end: at + 4,
  at,
  box: {
    left,
    right: left + 40,
    top,
    bottom: top + 20,
  },
})

const WORDS = [
  word({
    at: 0,
    left: 0,
    top: 0,
  }),
  word({
    at: 5,
    left: 50,
    top: 0,
  }),
  word({
    at: 10,
    left: 0,
    top: 30,
  }),
  word({
    at: 15,
    left: 50,
    top: 30,
  }),
]

test(
  'words are the word-like parts of the text, in any script',
  () => {
    const text = 'Merge “the PR”, then ship it—日本語です.'
    const found = wordSpans({ text }).map(({
      start,
      end,
    }) => text.slice(
      start,
      end,
    ))

    expect(found).toEqual(expect.arrayContaining([
      'Merge',
      'PR',
      'ship',
      'it',
    ]))
    expect(found).not.toContain('“')
    expect(found).not.toContain('.')
  },
)

test(
  'a point finds the word under it, the line first, and a tap too far from any word finds none',
  () => {
    expect(nearestWord({
      words: WORDS,
      x: 60,
      y: 10,
    })).toBe(1)
    expect(nearestWord({
      words: WORDS,
      x: 500,
      y: 35,
    })).toBe(3)
    expect(nearestWord({
      words: WORDS,
      x: 20,
      y: 100,
    })).toBe(2)
    expect(nearestWord({
      words: WORDS,
      x: 300,
      y: 10,
      within: 10,
    })).toBe(-1)
    expect(nearestWord({
      words: WORDS,
      x: 45,
      y: 10,
      within: 10,
    })).toBeGreaterThanOrEqual(0)
  },
)

test(
  'the shading has one box per line from its first selected word to its last',
  () => {
    expect(lineBoxes({
      words: WORDS,
      a: 1,
      b: 2,
    })).toEqual([
      {
        left: 50,
        right: 90,
        top: 0,
        bottom: 20,
      },
      {
        left: 0,
        right: 40,
        top: 30,
        bottom: 50,
      },
    ])
    expect(lineBoxes({
      words: WORDS,
      a: 0,
      b: 1,
    })).toEqual([
      {
        left: 0,
        right: 90,
        top: 0,
        bottom: 20,
      },
    ])
  },
)

test(
  'a selection finds its words again after a re-read, and is dropped when the text changed',
  () => {
    const after = WORDS.map(item => ({
      ...item,
      box: {
        ...item.box,
        top: item.box.top + 100,
      },
    }))

    expect(relocate({
      before: WORDS,
      after,
      a: 1,
      b: 2,
    })).toEqual({
      a: 1,
      b: 2,
    })
    expect(relocate({
      before: WORDS,
      after: after.slice(2),
      a: 0,
      b: 1,
    })).toBeNull()
  },
)
