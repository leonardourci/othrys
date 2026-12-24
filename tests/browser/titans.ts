import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

// The top bar folds other poleis first, so a Titan in a polis of its own keeps its button however many a file has made.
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
    ]) {
    await titan.owner({
      args: [
        'titan',
        'set',
        flag!,
        value!,
      ],
    })
  }
}
