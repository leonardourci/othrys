import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'an empty Oracle says nothing, and its list changes once, when the search is answered',
  async () => {
    const titan = await othrys.titan()
    const heldSearches: (() => void)[] = []
    let holding = false
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: ({ page }) => page.routeWebSocket(
        /\/ws(\?|$)/,
        socket => {
          const server = socket.connectToServer()
          socket.onMessage(message => {
            const sent = JSON.parse(String(message))

            if (holding && sent.name === 'oracle' && sent.args.length) {
              heldSearches.push(() => server.send(message))
            } else {
              server.send(message)
            }
          })
        },
      ),
    })
    const oracle = page.getByRole(
      'dialog',
      { name: 'Oracle' },
    )
    const search = oracle.getByRole(
      'combobox',
      { name: 'Oracle' },
    )
    const rows = oracle.getByRole('option')
    await page.locator('.oracle-trigger').click()
    await search.waitFor()
    expect(await rows.count()).toBe(0)
    expect(await oracle.getByText(/Nothing matches|0 results/).count()).toBe(0)
    await page.keyboard.press('Escape')

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Rename the export',
        '--brief',
        'The recorder names its voice files by date.',
      ],
    })
    await page.locator('.oracle-trigger').click()
    await search.fill('rename')
    await rows.filter({ hasText: 'Rename the export' }).waitFor()
    const before = await rows.allInnerTexts()
    holding = true
    await search.fill('voice')
    await until({
      what: 'the search to be on its way',
      check: () => heldSearches.length > 0,
    })
    expect(await rows.allInnerTexts()).toEqual(before)

    holding = false

    for (const release of heldSearches) {
      release()
    }

    await rows.filter({ hasText: 'Voice input' }).waitFor()
    expect((await rows.allInnerTexts())[0]).toContain('Rename the export')
  },
)
