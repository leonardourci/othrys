import { existsSync, writeFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const MARKER = '/tmp/othrys-retry-proof-marker'

test(
  'throwaway proof: fails on its first run and passes when run again',
  () => {
    const ranBefore = existsSync(MARKER)
    writeFileSync(
      MARKER,
      'ran\n',
    )
    expect(
      ranBefore,
      'the first run fails on purpose',
    ).toBe(true)
  },
)

test(
  'throwaway proof: fails on every run',
  () => {
    expect(
      1,
      'this test fails on purpose every time',
    ).toBe(2)
  },
)
