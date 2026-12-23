import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { startOthrys, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const login = ({ harness }: { harness: 'claude' | 'codex' }) => join(
  process.env.TMPDIR!,
  'othrys-run',
  `${harness}-login`,
)

const mark = ({
  harness,
  name,
  text = '',
}: {
  harness: 'claude' | 'codex'
  name: string
  text?: string
}) => {
  const path = join(
    login({ harness }),
    name,
  )
  writeFileSync(
    path,
    text,
  )
  onTestFinished(() => rmSync(
    path,
    { force: true },
  ))
}

test(
  'the usage window lists each account with what is left, its plan windows and the order dispatch picks it in',
  async () => {
    const titan = await othrys.titan()
    mark({
      harness: 'claude',
      name: 'percent',
      text: '40',
    })
    mark({
      harness: 'claude',
      name: 'priority',
      text: '0.5',
    })
    mark({
      harness: 'claude',
      name: 'windows',
      text: JSON.stringify([
        {
          label: 'week',
          percentRemaining: 40,
          resetsAt: '2099-01-04T09:00:00Z',
        },
      ]),
    })
    mark({
      harness: 'codex',
      name: 'signed-out',
    })
    const page = await titan.page()
    onTestFinished(() => page.close())

    const answer = await page.send({
      name: 'usage',
      args: [
        '--refresh',
        '--json',
      ],
    })

    expect(answer).toMatchObject({
      type: 'receipt',
      accounts: [
        {
          name: 'claude:test',
          provider: 'claude',
          state: 'usable',
          left: 40,
          pick: 1,
          windows: [
            {
              label: 'week',
              used: 60,
              resetsAt: '2099-01-04T09:00:00Z',
            },
          ],
        },
        {
          name: 'codex:test',
          provider: 'codex',
          state: 'signed-out',
          windows: [],
        },
      ],
    })
    expect((answer as { accounts: object[] }).accounts[1]).not.toHaveProperty('pick')
  },
)
