// Runs for: apps/server/github, apps/server/tasks, apps/web/src/tasks
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { openTitan } from '../setup/browser/page.ts'
import { workerLine } from '../setup/worker-log.ts'

const STOPPED = 'The run was canceled by @someone.'
const OUT_OF_TIME = 'The job has exceeded the maximum execution time of 30m0s'

let othrys: Othrys
const github = join(
  process.env.TMPDIR!,
  'github',
)

beforeAll(async () => {
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  othrys = await startOthrys()
})

test(
  'a pull request whose checks were stopped reads cancelled on its card, and one whose job ran out of time reads failed',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'linked',
        '--title',
        'Watch two runs',
      ],
    })

    for (const [
      number,
      note,
    ] of [
        [
          91,
          STOPPED,
        ],
        [
          92,
          OUT_OF_TIME,
        ],
      ] as const) {
      writeRecord({
        file: join(
          github,
          'o',
          'shop',
          `${number}.json`,
        ),
        content: JSON.stringify({
          state: 'open',
          checks: '3 passed, 0 failed, 1 cancelled, 4 total',
          cancelled: [
            {
              check: number,
              run: number,
              note,
            },
          ],
          runs: [number],
        }),
      })
      await titan.owner({
        args: [
          'link',
          'linked',
          '--url',
          `https://github.com/o/shop/pull/${number}`,
        ],
      })
    }

    await titan.owner({
      args: [
        'task',
        'refresh-links',
        'linked',
      ],
    })
    const { id } = await titan.task({ key: 'linked' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.locator(`[data-task="${id}"] .card-open`).click()
    const chip = ({ number }: { number: number }) => page.locator(`[data-floating-card] .card-link[href$="/${number}"]`)

    await chip({ number: 91 }).getByLabel('checks cancelled')
      .waitFor()
    expect(await chip({ number: 91 }).innerText()).toContain('cancelled')
    await chip({ number: 92 }).getByLabel('checks failed')
      .waitFor()
    expect(await chip({ number: 92 }).innerText()).not.toContain('cancelled')
  },
)

test.each([
  { screen: 'computer' },
  { screen: 'phone' },
])(
  'a document a worker links stands on its card, and a press opens it in the document window ($screen)',
  async ({ screen }) => {
    const titan = await othrys.titan()
    const key = `document-${screen}`
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        key,
        '--title',
        'Write the plan',
      ],
    })
    const folder = join(
      othrysHome(),
      'documents',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    writeFileSync(
      join(
        folder,
        `${key}.md`,
      ),
      '# The plan\n\nPaint the shelf first.\n',
    )
    const { id } = await workerLine({
      titan,
      key,
      line: `link: documents/${key}.md Plan for the shelf`,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      ...(screen === 'phone' ? {
        touch: true,
        viewport: {
          width: 390,
          height: 844,
        },
      } : {}),
    })
    onTestFinished(() => page.close())
    await page.locator(`[data-task="${id}"] .card-open`).click()
    await page.locator('[data-floating-card]').getByRole(
      'button',
      { name: 'Plan for the shelf' },
    )
      .click()
    await page.getByRole(
      'dialog',
      { name: 'Plan for the shelf' },
    ).getByText('Paint the shelf first.')
      .waitFor()
  },
)
