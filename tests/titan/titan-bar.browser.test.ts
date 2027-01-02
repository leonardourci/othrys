// Runs for: apps/server/memory, apps/server/titan, apps/server/settings, apps/web/src/pauses, apps/web/src/titan
// Holds: the top bar shows every Titan with its waiting count and marks the open one; where they do not fit, the others become one badge that opens the navigation sheet, as the open Titan does, and pressing either opener again or Escape closes it with focus back on the opener; the stop in the open Titan's segment asks first and its play resumes; the + makes a Titan with folders and accounts; a Titan's menu renames it and changes its icon in place, and a long press opens it on a phone; and Titans drag with the mouse and the keyboard.
import type { Locator, Page } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { savedSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const SMALL_PHONE = {
  width: 320,
  height: 640,
}
const NARROW_DESKTOP = {
  width: 900,
  height: 800,
}
const TOUCH_TARGET = 44
const NAME_OUTSIDE_RANDOM_TITAN_NAMES = 'Agrotera'
const FIRST_TITAN = 'default'
let othrys: Othrys
let poseidon: Titan
let artemis: Titan
let hades: Titan

beforeAll(async () => {
  othrys = await startOthrys()
  await until({
    what: 'the first Titan to get its random name',
    check: () => othrys.home().titans.some(({
      id,
      name,
    }) => id === FIRST_TITAN && name && name !== id),
  })
  await rename({
    titan: await othrys.titan({
      id: FIRST_TITAN,
      create: false,
    }),
    name: NAME_OUTSIDE_RANDOM_TITAN_NAMES,
  })
  poseidon = await othrys.titan()
  artemis = await othrys.titan()
  hades = await othrys.titan()

  for (const [
    titan,
    name,
  ] of [
      [
        poseidon,
        'Poseidon',
      ],
      [
        artemis,
        'Artemis',
      ],
      [
        hades,
        'Hades',
      ],
    ] as const) {
    await rename({
      titan,
      name,
    })
  }

  await hades.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      'terms',
      '--title',
      'Terms review',
    ],
  })
  await hades.owner({
    args: [
      'send',
      '--task',
      'terms',
      '--to-owner',
      '--text',
      'Approve the terms?',
    ],
  })
})

const titanBar = ({ page }: { page: Page }) => page.getByRole(
  'navigation',
  { name: 'Titan navigation' },
)

const button = ({
  within,
  name,
}: {
  within: Locator | Page
  name: string | RegExp
}) => within.getByRole(
  'button',
  {
    name,
    exact: typeof name === 'string',
  },
)

async function rename({
  titan,
  name,
}: {
  titan: Titan
  name: string
}) {
  await titan.owner({
    args: [
      'titan',
      'set',
      '--name',
      name,
    ],
  })
}

async function fitsWithoutScrolling({ page }: { page: Page }) {
  const bar = titanBar({ page })
  await until({
    what: 'the bar to fit',
    check: () => bar.evaluate(element => {
      const box = element.getBoundingClientRect()
      const parts = [...element.children].map(child => child.getBoundingClientRect())
      const inside = parts.every(part => part.left >= box.left && part.right <= box.right + 1)

      return element.scrollWidth <= element.clientWidth && inside
    }),
  })
}

test(
  'the bar shows every Titan with its waiting count and marks the open one, which alone has the stop',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    const bar = titanBar({ page })
    const current = ({ name }: { name: string }) => button({
      within: bar,
      name,
    }).getAttribute('aria-current')

    await button({
      within: bar,
      name: 'Poseidon',
    }).waitFor()
    expect(await current({ name: 'Poseidon' })).toBe('page')
    expect(await current({ name: 'Artemis' })).toBeNull()
    await button({
      within: bar,
      name: 'Hades',
    }).getByLabel(
      '1 waiting for you',
      { exact: true },
    )
      .waitFor()
    expect(await button({
      within: bar,
      name: 'Stop everything',
    }).count()).toBe(1)

    await button({
      within: bar,
      name: 'Hades',
    }).click()
    await page.waitForURL(`http://127.0.0.1:${othrys.port()}/titan/${hades.id}/`)
    await until({
      what: 'Hades to become the open Titan',
      check: async () => await current({ name: 'Hades' }) === 'page',
    })
    expect(await current({ name: 'Poseidon' })).toBeNull()
  },
)

test.each([
  {
    screen: 'a narrow desktop window',
    viewport: NARROW_DESKTOP,
    touch: false,
    extra: 12,
    label: /^\d+ more Titans$/,
  },
  {
    screen: 'a phone',
    viewport: PHONE,
    touch: true,
    extra: 0,
    label: /^\d+ more Titans, 1 waiting for you$/,
  },
  {
    screen: 'a small phone',
    viewport: SMALL_PHONE,
    touch: true,
    extra: 0,
    label: /^\d+ more Titans, 1 waiting for you$/,
  },
  {
    screen: 'a phone with more Titans than one render each could fold',
    viewport: PHONE,
    touch: true,
    extra: 56,
    label: /^[56]\d more Titans, 1 waiting for you$/,
  },
])(
  'on $screen the Titans that do not fit become one badge with their count and what waits in them, and it and the open Titan reach them',
  async ({
    viewport,
    touch,
    extra,
    label,
  }) => {
    const more = await Promise.all(Array.from(
      { length: extra },
      () => othrys.titan(),
    ))
    onTestFinished(async () => {
      for (const titan of more) {
        await titan.owner({
          args: [
            'titan',
            'remove',
            titan.id,
          ],
        })
      }
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
      viewport,
      touch,
    })
    const badge = button({
      within: titanBar({ page }),
      name: label,
    })
    const opener = button({
      within: titanBar({ page }),
      name: 'Poseidon: open navigation',
    })
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
    await badge.waitFor()
    await fitsWithoutScrolling({ page })
    await button({
      within: page,
      name: 'New Titan',
    }).waitFor()
    expect(await opener.getAttribute('aria-expanded')).toBe('false')
    expect((await opener.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH_TARGET)
    await opener.click()
    await sheet.waitFor()
    expect(await opener.getAttribute('aria-expanded')).toBe('true')
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    expect(await opener.evaluate(element => document.activeElement === element)).toBe(true)

    await badge.click()
    await sheet.waitFor()
    await opener.click()
    await sheet.waitFor({ state: 'hidden' })
    expect(await badge.getAttribute('aria-expanded')).toBe('false')
    await opener.click()
    await sheet.waitFor()
    await badge.click()
    await sheet.waitFor({ state: 'hidden' })
    expect(await opener.getAttribute('aria-expanded')).toBe('false')
    await badge.click()
    await sheet.waitFor()
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })
    expect(await badge.evaluate(element => document.activeElement === element)).toBe(true)

    await badge.click()
    await button({
      within: sheet,
      name: 'Artemis',
    }).click()
    await page.waitForURL(`http://127.0.0.1:${othrys.port()}/titan/${artemis.id}/`)
  },
)

test(
  'the stop in the open Titan’s segment asks first, stops the Titan, and its play resumes it after asking',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: artemis.id,
    })
    const segment = titanBar({ page })
    await button({
      within: segment,
      name: 'Stop everything',
    }).click()
    const confirm = page.getByRole(
      'dialog',
      { name: 'Stop everything?' },
    )
    await button({
      within: confirm,
      name: 'Stop everything',
    }).click()
    const play = button({
      within: segment,
      name: 'Resume',
    })
    await play.waitFor()
    expect(await play.getAttribute('data-ui-action')).toBe('play')
    await until({
      what: 'Artemis to be paused',
      check: () => Boolean(loadTitan({ titanId: artemis.id }).state.pause),
    })

    await play.click()
    const resume = page.getByRole(
      'dialog',
      { name: 'Resume everything?' },
    )
    await button({
      within: resume,
      name: 'Resume',
    }).click()
    await button({
      within: segment,
      name: 'Stop everything',
    }).waitFor()
    await until({
      what: 'Artemis to run again',
      check: () => !loadTitan({ titanId: artemis.id }).state.pause,
    })
  },
)

test(
  'the + makes a new Titan with a free Greek name, the folders that stayed and the accounts picked',
  async () => {
    const kept = poseidon.folder({ name: 'kept' })
    const dropped = poseidon.folder({ name: 'dropped' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    await button({
      within: titanBar({ page }),
      name: 'New Titan',
    }).click()
    const form = page.getByRole(
      'dialog',
      { name: 'New Titan' },
    )
    const name = (await form.getByRole(
      'button',
      { name: /^Edit / },
    ).textContent())!.trim()
    expect(othrys.home().titans.map(titan => titan.name)).not.toContain(name)

    for (const folder of [
      dropped,
      kept,
    ]) {
      await button({
        within: form,
        name: 'Add folder',
      }).click()
      await form.getByRole(
        'combobox',
        { name: 'Folder' },
      ).fill(folder)
      await page.keyboard.press('Enter')
      await button({
        within: form,
        name: `Remove ${folder}`,
      }).waitFor()
    }

    await button({
      within: form,
      name: `Remove ${dropped}`,
    }).click()
    await button({
      within: form,
      name: 'Accounts',
    }).click()
    await form.getByRole(
      'option',
      { name: 'claude:test' },
    ).click()
    await button({
      within: form,
      name: 'Add Titan',
    }).click()
    await until({
      what: 'the new Titan to be saved with its folder and account',
      check: () => {
        const titan = Object.values(savedSettings().titans).find(titan => titan.name === name)

        return titan?.folders?.join() === kept && titan.accounts?.join() === 'claude:test'
      },
    })
  },
)

const orderIn = async ({
  page,
  titans,
}: {
  page: Page
  titans: string[]
}) => {
  const buttons = await titanBar({ page }).getByRole('button')
    .all()
  const labels: string[] = []

  for (const button of buttons) {
    labels.push(await button.getAttribute('aria-label') ?? '')
  }

  return labels.filter(label => titans.includes(label))
}

const savedOrder = ({ titans }: { titans: string[] }) => othrys.home().titans
  .filter(titan => titans.includes(titan.name))
  .toSorted((
    a,
    b,
  ) => a.order - b.order)
  .map(titan => titan.name)

test(
  'a Titan’s menu renames it and changes its icon in place, in its own segment',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    const bar = titanBar({ page })
    await button({
      within: bar,
      name: 'Artemis',
    }).click({ button: 'right' })
    const menu = page.getByRole(
      'menu',
      { name: 'Artemis menu' },
    )
    await menu.getByRole(
      'menuitem',
      { name: 'Rename' },
    ).click()
    const field = bar.getByLabel('Titan name')
    await field.fill('Artemisia')
    await field.press('Enter')
    await button({
      within: bar,
      name: 'Artemisia',
    }).waitFor()
    await until({
      what: 'the new name to be saved',
      check: () => othrys.home().titans.some(titan => titan.id === artemis.id && titan.name === 'Artemisia'),
    })

    await button({
      within: bar,
      name: 'Artemisia',
    }).click({ button: 'right' })
    await page.getByRole(
      'menu',
      { name: 'Artemisia menu' },
    ).getByRole(
      'menuitem',
      { name: 'Change icon' },
    )
      .click()
    await page.getByRole(
      'listbox',
      { name: 'Change icon' },
    ).getByRole(
      'option',
      {
        name: 'nike',
        exact: true,
      },
    )
      .click()
    await bar.getByLabel('Titan name').press('Enter')
    await until({
      what: 'the new icon to be saved',
      check: () => othrys.home().titans.some(titan => titan.id === artemis.id && titan.icon === 'nike'),
    })
    await artemis.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Artemis',
        '--icon',
        'artemis',
      ],
    })
  },
)

test(
  'on a phone a long press on the open Titan opens its menu, without the nav shortcut no touch screen can press, and not the navigation sheet',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
      viewport: PHONE,
      touch: true,
    })
    const opener = button({
      within: titanBar({ page }),
      name: /open navigation/i,
    })
    await opener.waitFor()
    const box = (await opener.boundingBox())!
    const touch = await page.context().newCDPSession(page)
    await touch.send(
      'Input.dispatchTouchEvent',
      {
        type: 'touchStart',
        touchPoints: [
          {
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
          },
        ],
      },
    )
    await page.getByRole(
      'menu',
      { name: 'Poseidon menu' },
    ).waitFor()
    await touch.send(
      'Input.dispatchTouchEvent',
      {
        type: 'touchEnd',
        touchPoints: [],
      },
    )
    await page.getByRole(
      'menu',
      { name: 'Poseidon menu' },
    ).getByRole(
      'menuitem',
      { name: 'Rename' },
    )
      .waitFor()
    expect(await page.locator('[aria-label="Navigation"]').count()).toBe(0)
    expect(await opener.getAttribute('aria-expanded')).toBe('false')
    const hide = page.getByRole(
      'menu',
      { name: 'Poseidon menu' },
    ).getByRole(
      'menuitem',
      {
        name: 'Hide the nav',
        exact: true,
      },
    )
    expect((await hide.textContent())?.trim()).toBe('Hide')
  },
)

test(
  'Titans drag to a new place, with the mouse or the keyboard, and the place is saved',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    const ours = [
      'Poseidon',
      'Artemis',
    ]
    const bar = titanBar({ page })
    const segment = ({ name }: { name: string }) => button({
      within: bar,
      name,
    })
    await segment({ name: 'Artemis' }).waitFor()
    expect(await orderIn({
      page,
      titans: ours,
    })).toEqual(ours)

    const from = (await segment({ name: 'Artemis' }).boundingBox())!
    const to = (await segment({ name: 'Poseidon' }).boundingBox())!
    await page.mouse.move(
      from.x + from.width / 2,
      from.y + from.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      from.x + from.width / 2 - 20,
      from.y + from.height / 2,
      { steps: 5 },
    )
    await page.mouse.move(
      to.x + 10,
      to.y + to.height / 2,
      { steps: 10 },
    )
    await page.mouse.up()
    await until({
      what: 'Artemis to be saved before Poseidon',
      check: () => savedOrder({ titans: ours }).join() === 'Artemis,Poseidon',
    })
    expect(await orderIn({
      page,
      titans: ours,
    })).toEqual([
      'Artemis',
      'Poseidon',
    ])

    const dragging = () => page.locator('.workspace-axis').getAttribute('data-dragging')
    await segment({ name: 'Artemis' }).focus()
    await page.keyboard.press('Space')
    await until({
      what: 'Space to pick Artemis up',
      check: async () => await dragging() === 'titan',
    })
    await nextFrames({
      page,
      count: 2,
    })
    await page.keyboard.press('ArrowRight')
    await nextFrames({
      page,
      count: 2,
    })
    await page.keyboard.press('Space')
    await until({
      what: 'Space to put Artemis down',
      check: async () => await dragging() === null,
    })
    await until({
      what: 'the keyboard move to put Artemis back after Poseidon',
      check: () => savedOrder({ titans: ours }).join() === 'Poseidon,Artemis',
    })
  },
)
