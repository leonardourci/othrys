import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Titan } from '../othrys.ts'
import { editSettings } from '../settings-file.ts'

export async function nameInPolis({
  titan,
  name,
  polis,
}: {
  titan: Titan
  name: string
  polis: string
}) {
  editSettings({
    change: ({ document }) => {
      document.poleis = {
        [DEFAULT_POLIS]: {
          folders: [],
          accounts: Object.keys(document.accounts),
        },
        ...document.poleis,
        [polis]: {
          folders: [],
          accounts: ['claude:test'],
        },
      }
    },
  })

  for (const [
    flag,
    value,
  ] of [
      [
        '--name',
        name,
      ],
      [
        '--polis',
        polis,
      ],
    ] as const) {
    await titan.owner({
      args: [
        'titan',
        'set',
        flag,
        value,
      ],
    })
  }
}
