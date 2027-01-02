// Runs for: apps/server/preferences, apps/web/src/chat, apps/web/src/oracle, apps/web/src/preferences, apps/web/src/tasks
// Holds: hiding the nav is kept per layout and comes back from the chip, the top edge and the shortcut; a Titan's segment opens its menu from a right click, the context-menu key and Shift+F10, with its projects, live waiting counts, keyboard movement and project drag; below the 900px switch point the phone header opens Settings and the nav sheet and a task opens full screen with Summary, Chat and Activity, while at 900px the wide bar and inline tasks stay; on a touch screen a card's ⋯ opens its actions. Chromium and WebKit phone navigation check usable 44px targets, repeated opener activation and dismissal, and preserve mounted cached content, drafts and the reading point while socket replies are held; only an explicit composer tap focuses the editor.
import type { Locator, Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import type { ViewPreferences } from '#preferences/model.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { columnOf } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const WIDE = {
  width: 1440,
  height: 900,
}
const READING_PARAGRAPHS = 30
const OPENING_FRAMES = 1

const intersectsViewport = ({ target }: { target: Locator }) => target.evaluate(
  element => new Promise<boolean>(resolve => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect()
      resolve(entry?.isIntersecting === true && entry.intersectionRatio > 0)
    })
    observer.observe(element)
  }),
)

for (const engine of [
  'chromium',
  'webkit',
] as const) {
  test(
    `phone navigation preserves cached chats, drafts and reading position without automatic editor focus in ${engine}`,
    async () => {
      const { titan: first } = await titanWithProjects({
        name: `First ${engine}`,
        projects: [],
      })
      const { titan: second } = await titanWithProjects({
        name: `Second ${engine}`,
        projects: [],
      })
      const padding = 'A cached conversation paragraph.\n\n'.repeat(READING_PARAGRAPHS)
      await first.chat({ text: `First conversation\n\n${padding}Earlier reading point\n\n${padding}End of cached conversation` })
      await second.chat({ text: 'Second conversation' })
      let holdReplies = false
      const heldReplies: (() => void)[] = []
      const page = await openTitan({
        port: othrys.port(),
        titanId: first.id,
        engine,
        viewport: PHONE,
        touch: true,
        beforeLoad: async ({ page }) => {
          await page.routeWebSocket(
            /\/ws(\?|$)/,
            socket => {
              const server = socket.connectToServer()
              socket.onMessage(message => server.send(message))
              server.onMessage(message => {
                if (holdReplies) {
                  heldReplies.push(() => socket.send(message))

                  return
                }

                socket.send(message)
              })
            },
          )
        },
      })
      const firstChat = page.locator(`[data-titan-workspace="${first.id}"] .titan-chat`)
      const secondChat = page.locator(`[data-titan-workspace="${second.id}"] .titan-chat`)
      const firstMessage = firstChat.getByText(
        'First conversation',
        { exact: true },
      )
      await firstMessage.waitFor({ state: 'attached' })
      await secondChat.waitFor({ state: 'attached' })
      const destinationMessage = secondChat.getByText(
        'Second conversation',
        { exact: true },
      )
      await destinationMessage.waitFor({ state: 'attached' })
      const draft = firstChat.getByRole(
        'textbox',
        {
          name: 'Reply to Titan',
          exact: true,
        },
      )
      await draft.fill('Keep this draft')
      await page.evaluate(async () => {
        await document.fonts.ready
      })
      const readingPoint = firstChat.getByText(
        'Earlier reading point',
        { exact: true },
      )
      const endMarker = firstChat.getByText(
        'End of cached conversation',
        { exact: true },
      )
      await readingPoint.scrollIntoViewIfNeeded()
      await until({
        what: 'an earlier cached reading point in view',
        check: () => intersectsViewport({ target: readingPoint }),
      })
      expect(await intersectsViewport({ target: endMarker })).toBe(false)
      holdReplies = true

      const trigger = topBar({ page }).getByRole(
        'button',
        { name: 'open navigation' },
      )
      const tapsAtItsEdges = await trigger.evaluate(element => {
        const box = element.getBoundingClientRect()
        const middle = box.left + box.width / 2

        return [
          box.top + 2,
          box.bottom - 2,
        ].every(y => element.contains(document.elementFromPoint(
          middle,
          y,
        )))
      })
      expect(tapsAtItsEdges).toBe(true)
      await trigger.tap()
      const sheet = page.locator('[aria-label="Navigation"]')
      await sheet.waitFor()
      const triggerTarget = await trigger.boundingBox()
      expect(triggerTarget?.width).toBeGreaterThanOrEqual(44)
      expect(triggerTarget?.height).toBeGreaterThanOrEqual(44)
      const choice = sheet.getByRole(
        'button',
        {
          name: `Second ${engine}`,
          exact: true,
        },
      )
      await nextFrames({
        page,
        count: OPENING_FRAMES,
      })
      expect(await choice.count()).toBe(1)
      const choiceTarget = await choice.evaluate(element => {
        const box = element.getBoundingClientRect()
        const across = box.left >= 0 && box.right <= innerWidth
        const down = box.top >= 0 && box.bottom <= innerHeight

        return {
          width: box.width,
          height: box.height,
          inside: across && down,
          hit: element.contains(document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          )),
        }
      })
      expect(choiceTarget.width).toBeGreaterThanOrEqual(44)
      expect(choiceTarget.height).toBeGreaterThanOrEqual(44)
      expect(choiceTarget.inside).toBe(true)
      expect(choiceTarget.hit).toBe(true)
      const projectHeading = sheet.getByRole(
        'heading',
        {
          name: 'Projects',
          exact: true,
        },
      )
      await projectHeading.hover()
      await page.mouse.down()
      await page.mouse.move(
        380,
        60,
      )
      await page.mouse.up()
      expect(await sheet.isVisible()).toBe(true)
      await page.mouse.down()
      await projectHeading.hover()
      await page.mouse.up()
      expect(await sheet.isVisible()).toBe(true)
      await trigger.tap()
      await sheet.waitFor({ state: 'hidden' })
      expect(await trigger.getAttribute('aria-expanded')).toBe('false')
      await trigger.tap()
      await sheet.waitFor()
      await choice.tap()
      await sheet.waitFor({ state: 'detached' })
      await page.locator(`[data-titan-workspace="${second.id}"][data-active=true]`).waitFor()
      await firstMessage.waitFor({ state: 'attached' })
      await secondChat.waitFor({ state: 'attached' })
      await until({
        what: 'the cached destination message to enter the viewport',
        check: () => intersectsViewport({ target: destinationMessage }),
      })
      expect(await page.evaluate(() => document.activeElement?.matches('[contenteditable]'))).toBe(false)
      const destinationDraft = secondChat.getByRole(
        'textbox',
        {
          name: 'Reply to Titan',
          exact: true,
        },
      )
      await destinationDraft.tap()
      expect(await destinationDraft.evaluate(element => element.matches(':focus'))).toBe(true)
      await destinationDraft.fill('Write in this cached chat')
      expect(await destinationDraft.textContent()).toBe('Write in this cached chat')
      await trigger.tap()
      const returnChoice = sheet.getByRole(
        'button',
        {
          name: `First ${engine}`,
          exact: true,
        },
      )
      await returnChoice.focus()
      await page.keyboard.press('Enter')
      await sheet.waitFor({ state: 'detached' })
      await page.locator(`[data-titan-workspace="${first.id}"][data-active=true]`).waitFor()
      expect(await page.evaluate(() => document.activeElement?.matches('[contenteditable]'))).toBe(false)
      expect(await draft.textContent()).toBe('Keep this draft')
      await destinationMessage.waitFor({ state: 'attached' })
      await until({
        what: 'the cached reading point retained after returning without replies',
        check: () => intersectsViewport({ target: readingPoint }),
      })
      expect(await intersectsViewport({ target: endMarker })).toBe(false)
      holdReplies = false
      heldReplies.splice(0).forEach(forward => forward())
      await trigger.press('Enter')
      await sheet.waitFor()
      await trigger.focus()
      expect(await sheet.isVisible()).toBe(true)
      await trigger.press('Enter')
      await sheet.waitFor({ state: 'hidden' })
      expect(await trigger.getAttribute('aria-expanded')).toBe('false')
      await trigger.press('Space')
      await sheet.waitFor()
      await trigger.press('Space')
      await sheet.waitFor({ state: 'hidden' })
      expect(await trigger.getAttribute('aria-expanded')).toBe('false')
      await trigger.tap()
      await sheet.waitFor()
      await trigger.focus()
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      expect(await trigger.evaluate(element => document.activeElement === element)).toBe(true)
      await trigger.tap()
      await sheet.waitFor()
      await trigger.focus()
      const settings = topBar({ page }).getByRole(
        'button',
        {
          name: 'Settings',
          exact: true,
        },
      )
      await settings.click()
      await sheet.waitFor({ state: 'hidden' })
      expect(await page.locator('.settings-route').isVisible()).toBe(false)
      await trigger.tap()
      await sheet.waitFor()
      await settings.tap()
      await sheet.waitFor({ state: 'hidden' })
      expect(await page.locator('.settings-route').isVisible()).toBe(false)
      expect(await settings.evaluate(element => document.activeElement === element)).toBe(false)
      await trigger.tap()
      await sheet.waitFor()
      await trigger.focus()
      await settings.focus()
      await sheet.waitFor({ state: 'hidden' })
      expect(await settings.evaluate(element => document.activeElement === element)).toBe(true)
      await trigger.tap()
      await returnChoice.focus()
      await page.keyboard.press('Enter')
      await until({
        what: 'the current Titan choice to close navigation and return focus',
        check: () => trigger.evaluate(element =>
          element.getAttribute('aria-expanded') === 'false' && document.activeElement === element),
      })
      await draft.focus()
      await trigger.tap()
      await sheet.waitFor()
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
      await until({
        what: 'navigation closed',
        check: async () => await trigger.getAttribute('aria-expanded') === 'false',
      })
      expect(await trigger.evaluate(element => document.activeElement === element)).toBe(true)
      await trigger.tap()
      await sheet.waitFor()
      await page.touchscreen.tap(
        380,
        60,
      )
      await sheet.waitFor({ state: 'detached' })
    },
  )
}

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(() => othrys.restart())

async function titanWithProjects({
  name,
  projects,
}: {
  name: string
  projects: string[]
}) {
  const titan = await othrys.titan()
  await titan.owner({
    args: [
      'titan',
      'set',
      '--name',
      name,
    ],
  })

  const folders: string[] = []

  for (const project of projects) {
    const folder = titan.folder({ name: project })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        project,
        '--title',
        `${project} task`,
        '--project',
        folder,
      ],
    })
    folders.push(folder)
  }

  return {
    titan,
    folders,
  }
}

async function ask({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) {
  await titan.owner({
    args: [
      'send',
      '--task',
      key,
      '--to-owner',
      '--text',
      'Rebase before the preview?',
    ],
  })
}

const topBar = ({ page }: { page: Page }) => page.locator('header[aria-label="Othrys navigation"]')

const inView = ({
  page,
  selector,
}: {
  page: Page
  selector: string
}) => page.locator(selector).evaluate(element => {
  const box = element.getBoundingClientRect()

  const across = box.width > 0 && box.left >= 0 && box.right <= innerWidth

  return across && box.top >= 0 && box.top < innerHeight
})

test(
  'hiding the nav is kept for each layout, and takes the whole bar until the top edge or the shortcut brings it back',
  async () => {
    const { titan } = await titanWithProjects({
      name: 'Calliope',
      projects: ['notes'],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const bar = topBar({ page })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const composer = workspace.getByRole(
      'textbox',
      { name: 'Reply to Titan' },
    )
    const titanChips = bar.getByRole(
      'navigation',
      { name: 'Titan navigation' },
    )
    await titanChips.waitFor()
    await page.keyboard.press('ControlOrMeta+s')
    await bar.waitFor({ state: 'detached' })
    await until({
      what: 'the page to take the room the bar left',
      check: async () => {
        const bounds = await workspace.boundingBox()

        return bounds !== null && bounds.y < 20
      },
    })
    const hiddenBounds = await workspace.boundingBox()

    await page.mouse.move(
      600,
      1,
    )
    await titanChips.waitFor()
    await expect(workspace.boundingBox()).resolves.toEqual(hiddenBounds)
    await page.mouse.move(
      600,
      500,
    )
    await bar.waitFor({ state: 'detached' })

    await page.reload()
    await composer.click()
    await expect(bar.count()).resolves.toBe(0)
    await page.keyboard.press('ControlOrMeta+s')
    await titanChips.waitFor()
    await page.keyboard.press('ControlOrMeta+s')
    await bar.waitFor({ state: 'detached' })

    await page.keyboard.press('ControlOrMeta+s')
    await titanChips.waitFor()

    await page.setViewportSize(PHONE)
    const phoneNav = page.getByRole(
      'button',
      { name: 'open navigation' },
    )
    await phoneNav.waitFor()
    await phoneNav.click()
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
    await sheet.waitFor()
    await page.setViewportSize(WIDE)
    await sheet.waitFor({ state: 'detached' })
    await page.setViewportSize(PHONE)
    await phoneNav.waitFor()
    await expect(phoneNav.getAttribute('aria-expanded')).resolves.toBe('false')
    await page.keyboard.press('ControlOrMeta+s')
    await titanChips.waitFor()
    await page.setViewportSize(WIDE)
    await titanChips.getByRole(
      'button',
      {
        name: 'Calliope',
        exact: true,
      },
    ).waitFor()
    await page.mouse.move(
      600,
      500,
    )
    await page.keyboard.press('ControlOrMeta+s')
    await bar.waitFor({ state: 'detached' })
    await page.setViewportSize(PHONE)
    await titanChips.waitFor()
    await expect(page.locator('.phone-header').count()).resolves.toBe(0)
  },
)

test(
  'a Titan’s segment opens its menu from a right click, the context-menu key and Shift+F10, holding its projects as the old Titan menu did',
  async () => {
    const {
      titan,
      folders,
    } = await titanWithProjects({
      name: 'Hestia',
      projects: [
        'hearth',
        'ember',
      ],
    })
    await titanWithProjects({
      name: 'Thalia',
      projects: ['harvest'],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const bar = topBar({ page })
    const segment = bar.getByRole(
      'button',
      {
        name: 'Hestia',
        exact: true,
      },
    )
    const menu = page.getByRole(
      'menu',
      { name: 'Hestia menu' },
    )
    const rows = menu.getByRole(
      'group',
      { name: 'Projects' },
    ).getByRole('menuitem')
    const firstProjectIs = ({ name }: { name: RegExp }) =>
      rows.first().and(menu.getByRole(
        'menuitem',
        { name },
      ))
        .count()
    const focused = ({ item }: { item: ReturnType<Page['getByRole']> }) =>
      item.evaluate(element => document.activeElement === element)
    await segment.waitFor()

    const other = bar.getByRole(
      'button',
      {
        name: 'Thalia',
        exact: true,
      },
    )
    await other.focus()
    await page.keyboard.press('Shift+F10')
    const otherMenu = page.getByRole(
      'menu',
      { name: 'Thalia menu' },
    )
    await expect(focused({
      item: otherMenu.getByRole(
        'menuitem',
        { name: 'Rename' },
      ),
    })).resolves.toBe(true)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(focused({
      item: otherMenu.getByRole(
        'menuitem',
        {
          name: 'Hypnos preferences',
          exact: true,
        },
      ),
    })).resolves.toBe(true)
    await page.keyboard.press('ArrowDown')
    await expect(focused({
      item: otherMenu.getByRole(
        'menuitem',
        { name: 'Hypnos summary' },
      ),
    })).resolves.toBe(true)
    await page.keyboard.press('ArrowDown')
    await expect(focused({
      item: otherMenu.getByRole(
        'menuitem',
        { name: /^harvest\b/ },
      ),
    })).resolves.toBe(true)
    await page.keyboard.press('Escape')
    await otherMenu.waitFor({ state: 'detached' })
    await expect(focused({ item: other })).resolves.toBe(true)

    await expect(bar.getByRole(
      'button',
      { name: /^(hearth|ember|Add project)/ },
    ).count()).resolves.toBe(0)

    await segment.click({ button: 'right' })
    await menu.waitFor()
    await ask({
      titan,
      key: 'ember',
    })
    await menu.getByRole(
      'menuitem',
      { name: /^ember.*waiting for you/ },
    ).waitFor()
    await page.mouse.click(
      900,
      700,
    )
    await menu.waitFor({ state: 'detached' })

    await segment.focus()
    await page.keyboard.press('ContextMenu')
    await menu.waitFor()
    await expect(focused({
      item: menu.getByRole(
        'menuitem',
        { name: 'Rename' },
      ),
    })).resolves.toBe(true)
    await page.keyboard.press('End')
    await expect(focused({
      item: menu.getByRole(
        'menuitem',
        { name: /^Hide the nav/ },
      ),
    })).resolves.toBe(true)
    await expect(firstProjectIs({ name: /^hearth\b/ })).resolves.toBe(1)
    const hearth = await titan.owner({
      args: [
        'project',
        'show',
        folders[0]!,
      ],
    })
    const ember = await titan.owner({
      args: [
        'project',
        'show',
        folders[1]!,
      ],
    })
    const from = await rows.nth(1).boundingBox()
    const to = await rows.first().boundingBox()

    if (!from || !to) {
      throw new Error('Both project rows must be visible to drag')
    }

    await page.mouse.move(
      from.x + 40,
      from.y + from.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      to.x + 40,
      to.y + 4,
      { steps: 12 },
    )
    await expect(page.locator('.workspace-axis').getAttribute('data-dragging')).resolves.toBe('project')
    await page.mouse.up()
    await until({
      what: 'the dragged project order to be saved',
      check: async () => {
        const shown = await titan.owner({
          args: [
            'view',
            'show',
          ],
        })
        const order = (shown.view as ViewPreferences).workspace.projectOrder
        const emberPosition = order.findIndex(project => project === ember.project)
        const hearthPosition = order.findIndex(project => project === hearth.project)

        return emberPosition >= 0 && hearthPosition > emberPosition
      },
    })
    await page.reload()
    await segment.click({ button: 'right' })
    await expect.poll(() => firstProjectIs({ name: /^ember\b/ })).toBe(1)

    await page.keyboard.press('Home')

    for (const step of [
      'Change icon',
      'Hypnos preferences',
      'Hypnos summary',
      'Ideas',
      'ember',
    ]) {
      await page.keyboard.press('ArrowDown')
      expect(await page.evaluate(() => document.activeElement?.textContent ?? '')).toContain(step)
    }

    await page.keyboard.press('Enter')
    await menu.waitFor({ state: 'detached' })
    await until({
      what: 'the chosen project to be in view',
      check: () => inView({
        page,
        selector: `[data-titan-workspace="${titan.id}"] [data-column="${columnOf({ path: folders[1]! })}"]`,
      }),
    })
  },
)

test(
  'a wide touch screen keeps a chip that brings a hidden nav back',
  async () => {
    const { titan } = await titanWithProjects({
      name: 'Clio',
      projects: [],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: WIDE,
      touch: true,
    })
    const titanChips = topBar({ page }).getByRole(
      'navigation',
      { name: 'Titan navigation' },
    )
    await titanChips.waitFor()
    await page.keyboard.press('ControlOrMeta+s')
    await titanChips.waitFor({ state: 'detached' })
    await page.getByRole(
      'button',
      { name: 'Show the nav' },
    ).tap()
    await titanChips.waitFor()
  },
)

test(
  'below the switch point the phone header opens Settings and a nav sheet and tasks open full screen; at it the wide bar and inline tasks stay',
  async () => {
    const {
      titan,
      folders,
    } = await titanWithProjects({
      name: 'Erato',
      projects: [
        'alpha',
        'beta',
        'gamma',
      ],
    })
    await ask({
      titan,
      key: 'gamma',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 899,
        height: 800,
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const header = topBar({ page })
    await header.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    ).waitFor()
    const settingsNavigation = header.getByRole(
      'button',
      {
        name: 'Open navigation',
        exact: true,
      },
    )
    const settingsSheet = page.getByRole(
      'dialog',
      {
        name: 'Navigation',
        exact: true,
      },
    )
    await settingsNavigation.click()
    await settingsSheet.waitFor()
    await settingsNavigation.click()
    await settingsSheet.waitFor({ state: 'hidden' })
    expect(await settingsNavigation.getAttribute('aria-expanded')).toBe('false')
    await header.getByRole(
      'button',
      { name: 'Close Settings' },
    ).click()
    await workspace.waitFor()
    await expect(header.getByRole(
      'button',
      { name: 'Waiting on you' },
    ).count()).resolves.toBe(0)
    await expect(workspace.getByRole(
      'region',
      { name: 'Waiting on you' },
    ).count()).resolves.toBe(0)

    await header.getByRole(
      'button',
      { name: 'open navigation' },
    ).click()
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
    await sheet.waitFor()
    await expect(sheet.getByRole(
      'button',
      { name: /^(Needs you|Settings)\b/ },
    ).count()).resolves.toBe(0)
    const backgroundTitan = header.getByRole(
      'group',
      {
        name: 'Titans',
        exact: true,
      },
    )
      .getByRole('button')
      .first()
    expect(await backgroundTitan.getAttribute('aria-current')).toBeNull()
    await backgroundTitan.click({ button: 'right' })
    await sheet.waitFor({ state: 'hidden' })
    expect(await page.getByRole('menu').count()).toBe(0)
    await header.getByRole(
      'button',
      { name: 'open navigation' },
    ).click()
    await sheet.waitFor()
    await sheet.getByRole(
      'button',
      { name: /^gamma/ },
    ).click()
    await until({
      what: 'the chosen project to fill the screen',
      check: () => inView({
        page,
        selector: `[data-titan-workspace="${titan.id}"] [data-column="${columnOf({ path: folders[2]! })}"]`,
      }),
    })
    await expect(sheet.count()).resolves.toBe(0)

    await workspace.locator(`[data-column="${columnOf({ path: folders[2]! })}"] .card-open`).click()
    const task = page.locator('[data-floating-card]')
    await task.getByRole(
      'tab',
      { name: 'Chat' },
    ).click()
    await until({
      what: 'the task to fill the screen on its chat',
      check: () => task.evaluate(element => {
        const box = element.getBoundingClientRect()
        const details = element.querySelector('.card-details')
        const composer = element.querySelector('.task-chat .composer-text')

        return box.width === innerWidth && box.height === innerHeight
          && details?.getClientRects().length === 0 && composer?.getClientRects().length === 1
      }),
    })
    await expect(task.getByRole('tab').allTextContents()).resolves.toEqual([
      'Summary',
      'Chat',
      'Activity',
    ])
    await page.setViewportSize({
      width: 900,
      height: 800,
    })
    await task.getByRole(
      'tab',
      {
        name: 'Summary',
        selected: true,
      },
    ).waitFor()
    await task.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await task.waitFor({ state: 'detached' })

    await header.getByRole(
      'navigation',
      { name: 'Titan navigation' },
    ).waitFor()
    await workspace.locator(`[data-column="${columnOf({ path: folders[0]! })}"] .card-open`).click()
    await task.locator('[role="tabpanel"]').first()
      .waitFor()
    const beside = await task.evaluate(card => card.getBoundingClientRect().width < innerWidth)
    expect(beside).toBe(true)
    await expect(workspace.getByRole(
      'button',
      { name: 'Card actions' },
    ).first()
      .isVisible()).resolves.toBe(false)
  },
)

test(
  'on a touch screen a tap opens a card and its ⋯ opens the card’s actions',
  async () => {
    const {
      titan,
      folders,
    } = await titanWithProjects({
      name: 'Urania',
      projects: ['dawn'],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    const card = page.locator(`[data-titan-workspace="${titan.id}"] [data-column="${columnOf({ path: folders[0]! })}"] [data-task]`)
    const actions = card.locator('.card-menu')
    await card.getByRole(
      'button',
      { name: 'Card actions' },
    ).tap()
    await actions.getByRole(
      'button',
      { name: 'Hide' },
    ).waitFor()
    await card.getByRole(
      'button',
      { name: 'Card actions' },
    ).tap()
    await until({
      what: 'the second tap to close the actions',
      check: () => actions.evaluate(element => !element.matches(':popover-open')),
    })

    await card.locator('.card-open').tap()
    await page.locator('[data-floating-card]').waitFor()
    await expect(page.locator('.card-menu:popover-open').count()).resolves.toBe(0)
  },
)

test(
  'WebKit keeps the open phone page aligned when resize observations span a shrink and growth, on the chat and on the rows',
  async () => {
    for (let index = 0; index < 6; index++) {
      await titanWithProjects({
        name: `Before resize ${index}`,
        projects: [],
      })
    }

    const { titan } = await titanWithProjects({
      name: 'Resize target',
      projects: ['resize-project'],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'webkit',
      viewport: PHONE,
      touch: true,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          let held = false
          const pending = new Map<ResizeObserver, () => void>()
          const NativeResizeObserver = ResizeObserver
          window.ResizeObserver = class extends NativeResizeObserver {
            // eslint-disable-next-line othrys/object-params -- ResizeObserver owns the constructor signature.
            constructor(callback: ResizeObserverCallback) {
              // eslint-disable-next-line othrys/object-params -- ResizeObserver supplies entries and observer.
              super((
                entries,
                observer,
              ) => {
                if (held) {
                  pending.set(
                    observer,
                    () => callback(
                      entries,
                      observer,
                    ),
                  )
                } else {
                  callback(
                    entries,
                    observer,
                  )
                }
              })
            }
          }
          addEventListener(
            'hold-resizes',
            () => {
              held = true
            },
          )
          addEventListener(
            'release-resizes',
            () => {
              held = false
              const callbacks = [...pending.values()]
              pending.clear()
              callbacks.forEach(callback => callback())
            },
          )
        })
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const chat = workspace.getByRole(
      'complementary',
      {
        name: 'Titan’s chat',
        exact: true,
      },
    )
    const rows = workspace.getByRole(
      'list',
      {
        name: 'Projects',
        exact: true,
      },
    )
    const chatIsAligned = async () => Math.abs((await chat.boundingBox())?.x ?? Infinity) <= 1
    await until({
      what: 'the active phone chat to align before resizing',
      check: chatIsAligned,
    })
    await page.evaluate(() => dispatchEvent(new Event('hold-resizes')))
    await page.setViewportSize({
      width: 320,
      height: PHONE.height,
    })
    await nextFrames({
      page,
      count: 3,
    })
    await page.setViewportSize({
      width: 375,
      height: PHONE.height,
    })
    await nextFrames({
      page,
      count: 3,
    })
    await page.evaluate(() => dispatchEvent(new Event('release-resizes')))
    await until({
      what: 'the active phone chat to remain aligned after batched resizes',
      check: chatIsAligned,
    })
    await page.evaluate(() => dispatchEvent(new Event('hold-resizes')))
    await page.setViewportSize({
      width: 390,
      height: PHONE.height,
    })
    await nextFrames({
      page,
      count: 3,
    })
    await page.setViewportSize({
      width: 375,
      height: PHONE.height,
    })
    await nextFrames({
      page,
      count: 3,
    })
    const rowsPage = await rows.evaluate(rows => {
      rows.scrollIntoView({
        behavior: 'instant',
        block: 'nearest',
        inline: 'start',
      })
      dispatchEvent(new Event('release-resizes'))
      const box = rows.getBoundingClientRect()

      return {
        left: box.left,
        width: box.width,
      }
    })
    expect(Math.abs(rowsPage.left)).toBeLessThanOrEqual(1)
    expect(Math.round(rowsPage.width)).toBe(375)

    for (const width of [
      390,
      320,
    ]) {
      await page.setViewportSize({
        width,
        height: PHONE.height,
      })
      await until({
        what: `the project rows to fill a screen of ${width} px`,
        check: async () => {
          const box = await rows.boundingBox()

          return Math.abs(box?.x ?? Infinity) <= 1 && Math.round(box!.width) === width
        },
      })
    }
  },
)
