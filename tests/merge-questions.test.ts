import { expect, test } from 'vitest'
import { canonicalMergeQuestion } from '#tasks/delivery/merge-questions.ts'
import type { Card } from '#tasks/model.ts'

test(
  'finding a card\'s merge question reads each card\'s links a bounded number of times, however many merge questions exist',
  () => {
    const CARDS = 40
    let reads = 0
    const cards: Record<string, Card> = {}

    for (let i = 0; i < CARDS; i++) {
      const url = `https://github.com/o/r/pull/${i}`
      const links = [
        {
          kind: 'github_pr',
          url,
        },
      ]
      cards[`c${i}`] = {
        id: `c${i}`,
        get links() {
          reads++

          return links
        },
        asks: [
          {
            id: `a${i}`,
            at: '2026-12-11T00:00:00.000Z',
            actor: 'titan',
            audience: 'owner',
            kind: 'merge',
            url,
            question: 'Merge?',
          },
        ],
      } as unknown as Card
    }

    const found = canonicalMergeQuestion({
      cards,
      card: cards.c7!,
      url: 'https://github.com/o/r/pull/7',
    })

    expect(found?.ask.id).toBe('a7')
    // One pass to find aliases and one for the observed time; per-question rescans would read CARDS * CARDS times.
    expect(reads).toBeLessThanOrEqual(CARDS * 2)
  },
)
