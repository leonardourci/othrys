// The pictures beside each feature on the site, cut to the part they show, for a computer and a phone, light and dark.
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Locator, Page } from 'playwright-core'
import { beforeAll, afterAll, test } from 'vitest'
import { fakeLavish } from '#test-setup/lavish.ts'
import { editSettings } from '#test-setup/settings-file.ts'
import { calmMachine } from './calm-machine.ts'
import { madeUpHome, openBrowser, openView, pause, PI_ACCOUNT, RAW_PICTURES, THEMES, type MadeUpHome, type Screen } from './made-up-home.ts'

const STILLS = join(
  RAW_PICTURES,
  'stills',
)
const SETTLE_MS = 700

let home: MadeUpHome
let browser: Browser

beforeAll(async () => {
  mkdirSync(
    STILLS,
    { recursive: true },
  )
  const opened = await Promise.all([
    madeUpHome(),
    openBrowser(),
  ])
  home = opened[0]
  browser = opened[1]
})

afterAll(() => browser.close())

// The login folders of the made-up accounts lie in a scratch folder; the picture shows them where people keep them.
const hideScratchPaths = ({ page }: { page: Page }) => page.evaluate(() => {
  const homes: Record<string, string> = {
    'claude-login': '~/.claude',
    'claude-team': '~/.claude-team',
    'codex-login': '~/.codex',
  }
  const texts = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
  )

  while (texts.nextNode()) {
    const folder = /^\/(?:private\/)?tmp\/.*\/([^/]+)$/.exec(texts.currentNode.textContent ?? '')?.[1]

    if (folder) {
      texts.currentNode.textContent = homes[folder] ?? folder
    }
  }
})

type View = Awaited<ReturnType<typeof openView>>

// Takes one picture on every asked screen in both themes, all at once.
async function take({
  name,
  screens = [
    'computer',
    'phone',
  ],
  tall,
  show,
  beforeLoad,
}: {
  name: string
  screens?: Screen[]
  tall?: Partial<Record<Screen, number>>
  show({ view }: { view: View }): Promise<Locator | undefined>
  beforeLoad?({ page }: { page: Page }): Promise<void>
}) {
  await Promise.all(screens.flatMap(screen => THEMES.map(async theme => {
    const path = join(
      STILLS,
      `${name}-${screen}-${theme}.png`,
    )
    const view = await openView({
      browser,
      ...home,
      screen,
      theme,
      beforeLoad,
      tall: tall?.[screen],
    })

    try {
      const part = await show({ view })
      await hideScratchPaths({ page: view.page })
      // A window cut out of the page would show what lies behind its round corners.
      await part?.evaluate(element => {
        (element as HTMLElement).style.borderRadius = '0'
      })
      await pause({ ms: SETTLE_MS })
      await (part ?? view.page).screenshot({
        path,
        animations: 'disabled',
      })
    } catch (error) {
      await view.page.screenshot({
        path: path.replace(
          '.png',
          '-failed.png',
        ),
      })
      throw error
    } finally {
      await view.page.context().close()
    }
  })))
}

const press = ({
  view,
  target,
}: {
  view: View
  target: Locator
}) => view.screen === 'phone' ? target.tap() : target.click()

const openTask = async ({
  view,
  key,
}: {
  view: View
  key: string
}) => {
  const { id } = await home.titan.task({ key })
  const card = view.page.locator(`[data-floating-card="${id}"]`)
  await view.page.locator(`[data-task="${id}"] .card-open`).click()
  await card.waitFor()

  return card
}

const openUsage = async ({ view }: { view: View }) => {
  await press({
    view,
    target: view.page.getByRole(
      'button',
      { name: 'Usage' },
    ),
  })

  return view.page.getByRole(
    'dialog',
    { name: 'Usage' },
  )
}

test(
  'voice',
  () => take({
    name: 'voice',
    screens: ['phone'],
    beforeLoad: ({ page }) => page.addInitScript(() => localStorage.setItem(
      'othrys-voice',
      'mock',
    )),
    show: async ({ view }) => {
      await press({
        view,
        target: view.workspace.getByRole(
          'button',
          {
            name: 'Dictate reply',
            exact: true,
          },
        ),
      })
      await pause({ ms: 3_200 })

      return undefined
    },
  }),
)

test(
  'board',
  () => take({
    name: 'board',
    screens: ['phone'],
    show: async ({ view }) => {
      await view.workspace.getByRole(
        'button',
        {
          name: 'New task in storefront',
          exact: true,
        },
      ).evaluate(element => element.scrollIntoView({ inline: 'center' }))

      return undefined
    },
  }),
)

test(
  'task',
  () => take({
    name: 'task',
    tall: { computer: 860 },
    show: async ({ view }) => {
      const card = await openTask({
        view,
        key: 'search',
      })

      if (view.screen === 'phone') {
        await press({
          view,
          target: card.getByRole(
            'tab',
            { name: 'Chat' },
          ).or(card.getByRole(
            'button',
            {
              name: 'Chat',
              exact: true,
            },
          ))
            .first(),
        }).catch(() => undefined)

        return undefined
      }

      return card
    },
  }),
)

test(
  'drawing',
  async () => {
    fakeLavish()
    const file = join(
      process.env.TMPDIR!,
      'paying.html',
    )
    copyFileSync(
      join(
        import.meta.dirname,
        'drawing.html',
      ),
      file,
    )
    await home.titan.owner({
      args: [
        'drawing',
        '--task',
        'cards',
        '--page',
        file,
      ],
    })
    await take({
      name: 'drawing',
      show: async ({ view }) => {
        const card = await openTask({
          view,
          key: 'cards',
        })
        const drawing = view.page.getByRole(
          'region',
          { name: /^Drawing / },
        )

        if (!await drawing.isVisible()) {
          await press({
            view,
            target: card.getByRole(
              'button',
              { name: /^Open drawing / },
            ),
          })
        }

        await drawing.waitFor()
        const inside = drawing.locator('iframe').contentFrame()
        await press({
          view,
          target: drawing.getByRole(
            'radio',
            { name: 'Comment' },
          ).or(drawing.getByRole(
            'button',
            {
              name: 'Comment',
              exact: true,
            },
          ))
            .first(),
        })
        await inside.getByText('Pick a card').click()
        const note = card.locator('.comment-card .composer-text')
        await note.waitFor()

        if (!await note.textContent()) {
          await note.fill('Show the expiry date too.')
        }

        return undefined
      },
    })
  },
)

test(
  'comment',
  () => take({
    name: 'comment',
    show: async ({ view }) => {
      await view.workspace.getByText('are being built').first()
        .evaluate(element => {
          getSelection()!.selectAllChildren(element)
        })
      const name = view.screen === 'phone' ? 'Comment' : 'Comment on selection'
      await press({
        view,
        target: view.page.getByRole(
          'button',
          {
            name,
            exact: true,
          },
        ),
      })
      await view.page.keyboard.type('Rate limits first, please. A customer waits for them.')

      return undefined
    },
  }),
)

// Pi has no plan to measure, so its account is left out of the picture of the plans. It comes last: the account's worker loses it.
test(
  'usage',
  async () => {
    editSettings({
      change: ({ document }) => {
        delete document.accounts[PI_ACCOUNT]
        document.poleis!.studio!.accounts = Object.keys(document.accounts)
      },
    })
    await take({
      name: 'usage',
      show: async ({ view }) => {
        const usage = await openUsage({ view })
        await usage.getByRole(
          'button',
          { name: 'Read accounts again' },
        ).click()

        return view.screen === 'phone' ? undefined : usage
      },
    })
  },
)

test(
  'machines',
  async () => {
    const address = await calmMachine()
    editSettings({
      change: ({ document }) => {
        document.global.machines = {
          here: address,
          others: [],
        }
      },
    })
    await take({
      name: 'machines',
      tall: {
        computer: 568,
        phone: 640,
      },
      show: async ({ view }) => {
        const usage = await openUsage({ view })
        await press({
          view,
          target: usage.getByRole(
            'tab',
            { name: 'Machines' },
          ),
        })
        await press({
          view,
          target: usage.getByRole(
            'button',
            { name: 'Open studio' },
          ).first(),
        })
        await press({
          view,
          target: usage.getByRole(
            'radio',
            {
              name: '6 hours',
              exact: true,
            },
          ),
        })

        return view.screen === 'phone' ? undefined : usage
      },
    })
  },
)
