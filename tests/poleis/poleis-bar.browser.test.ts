// Runs for: apps/server/memory, apps/server/poleis, apps/server/settings, apps/web/src/pauses, apps/web/src/poleis
// Holds: the top bar shows one badge per polis with its Titans and waiting counts and marks the open one; at 1280px eight poleis fold instead of scrolling and on a phone the open Titan opens the nav sheet; a 900px window that hides the open polis's other Titans reaches them through the nav sheet; the stop in the open Titan's segment asks first and its play resumes; the + makes a Titan in the polis picked from the list; and New polis suggests a free city, icon and color and saves through `othrys polis`; a Titan's menu renames it and changes its icon in place, and a long press opens it on a phone; Titans drag inside their polis with the mouse and the keyboard but never into another; and a polis opens the Titan last used there.
import type { Locator, Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const SMALL_PHONE = {
  width: 320,
  height: 640,
}
const LAPTOP = {
  width: 1280,
  height: 800,
}
const NARROW_DESKTOP = {
  width: 900,
  height: 800,
}
const NAME_OUTSIDE_RANDOM_TITAN_NAMES = 'Agrotera'
const FIRST_TITAN = 'default'
const MORE_POLEIS = [
  'laboratory',
  'west-clinic',
  'east-studio',
  'rose-garden',
  'iron-forge',
  'old-harbour',
]

let othrys: Othrys
let poseidon: Titan
let artemis: Titan
let hades: Titan

async function titanIn({
  name,
  polis,
}: {
  name: string
  polis: string
}) {
  const titan = await othrys.titan()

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

  return titan
}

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
  poseidon = await titanIn({
    name: 'Poseidon',
    polis: 'personal',
  })
  artemis = await titanIn({
    name: 'Artemis',
    polis: 'personal',
  })
  hades = await titanIn({
    name: 'Hades',
    polis: 'work',
  })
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

beforeEach(() => {
  editSettings({
    change: ({ document }) => {
      document.poleis = {
        personal: {
          folders: [],
          accounts: ['claude:test'],
          icon: 'temple',
          color: 'teal',
        },
        work: {
          folders: [],
          accounts: ['codex:test'],
          icon: 'stoa',
          color: 'violet',
        },
      }
      const ours = [
        poseidon,
        artemis,
      ].map(titan => titan.id)

      for (const [
        id,
        titan,
      ] of Object.entries(document.titans)) {
        if (!ours.includes(id)) {
          titan.polis = 'work'
        }
      }
    },
  })
})

const titanBar = ({ page }: { page: Page }) => page.getByRole(
  'navigation',
  { name: 'Titan navigation' },
)

const polis = ({
  page,
  name,
}: {
  page: Page
  name: string
}) => titanBar({ page }).getByRole(
  'group',
  {
    name: `Polis ${name}`,
    exact: true,
  },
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
  'the bar shows one badge per polis with its Titans and their waiting counts, and the badge of the open Titan is the current one',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    const personal = polis({
      page,
      name: 'personal',
    })
    const work = polis({
      page,
      name: 'work',
    })
    await button({
      within: personal,
      name: 'Poseidon',
    }).waitFor()
    expect(await button({
      within: personal,
      name: 'Poseidon',
    }).getAttribute('aria-current')).toBe('page')
    await button({
      within: personal,
      name: 'Artemis',
    }).waitFor()
    await button({
      within: work,
      name: 'Hades',
    }).waitFor()
    await work.getByLabel(
      '1 waiting for you',
      { exact: true },
    ).first()
      .waitFor()
    expect(await personal.getAttribute('data-current')).toBe('true')
    expect(await work.getAttribute('data-current')).toBeNull()
    expect(await personal.locator('[data-icon="polis-temple"]').count()).toBe(1)
    expect(await work.locator('[data-icon="polis-stoa"]').count()).toBe(1)
    expect(await button({
      within: work,
      name: 'Stop everything',
    }).count()).toBe(0)

    await button({
      within: work,
      name: 'Hades',
    }).click()
    await page.waitForURL(`http://127.0.0.1:${othrys.port()}/titan/${hades.id}/`)
    await until({
      what: 'work to become the current polis',
      check: async () => await work.getAttribute('data-current') === 'true',
    })
    await button({
      within: work,
      name: 'Stop everything',
    }).waitFor()
    expect(await personal.getAttribute('data-current')).toBeNull()
  },
)

test(
  'at 1280 px eight poleis fold the other poleis to their icons instead of scrolling, and on a phone the open Titan opens the navigation sheet',
  async () => {
    editSettings({
      change: ({ document }) => {
        for (const name of MORE_POLEIS) {
          document.poleis![name] = {
            folders: [],
            accounts: ['claude:test'],
          }
        }
      },
    })
    const laptop = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
      viewport: LAPTOP,
    })

    for (const name of MORE_POLEIS) {
      await polis({
        page: laptop,
        name,
      }).waitFor()
    }

    await fitsWithoutScrolling({ page: laptop })
    expect(Number(await titanBar({ page: laptop }).getAttribute('data-fit'))).toBeGreaterThan(0)
    expect(await button({
      within: polis({
        page: laptop,
        name: 'work',
      }),
      name: 'Hades',
    }).count()).toBe(0)
    await polis({
      page: laptop,
      name: 'personal',
    }).getByText(
      'Poseidon',
      { exact: true },
    )
      .waitFor()

    editSettings({
      change: ({ document }) => {
        for (const name of MORE_POLEIS) {
          delete document.poleis![name]
        }
      },
    })
    const phone = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
      viewport: PHONE,
      touch: true,
    })
    const opener = button({
      within: titanBar({ page: phone }),
      name: /open navigation/i,
    })
    await opener.waitFor()
    await fitsWithoutScrolling({ page: phone })
    await button({
      within: phone,
      name: 'New Titan or polis',
    }).waitFor()
    expect(await opener.getAttribute('aria-expanded')).toBe('false')
    await opener.tap()
    const sheet = phone.locator('[aria-label="Navigation"]')
    await sheet.waitFor()
    expect(await opener.getAttribute('aria-expanded')).toBe('true')
  },
)

test(
  'on a phone the poleis that do not fit become one badge with their count and what waits in them, which opens the navigation sheet',
  async () => {
    editSettings({
      change: ({ document }) => {
        for (const name of MORE_POLEIS) {
          document.poleis![name] = {
            folders: [],
            accounts: ['claude:test'],
          }
        }
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
      viewport: SMALL_PHONE,
      touch: true,
    })
    const more = button({
      within: titanBar({ page }),
      name: /^\d+ more poleis, \d+ waiting for you$/,
    })
    await more.waitFor()
    await fitsWithoutScrolling({ page })
    await button({
      within: titanBar({ page }),
      name: 'New Titan or polis',
    }).waitFor()

    await more.tap()
    await page.locator('[aria-label="Navigation"]').getByText(
      'Hades',
      { exact: true },
    )
      .waitFor()
  },
)

test(
  'when a narrow desktop window hides the open polis’s other Titans, its open Titan opens the navigation sheet that reaches them',
  async () => {
    editSettings({
      change: ({ document }) => {
        for (const name of MORE_POLEIS) {
          document.poleis![name] = {
            folders: [],
            accounts: ['claude:test'],
          }
        }
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
      viewport: NARROW_DESKTOP,
    })
    const personal = polis({
      page,
      name: 'personal',
    })
    const opener = button({
      within: personal,
      name: 'Poseidon: open navigation',
    })
    await opener.waitFor()
    expect(await button({
      within: titanBar({ page }),
      name: 'Artemis',
    }).count()).toBe(0)
    expect(await opener.getAttribute('aria-haspopup')).toBe('dialog')
    expect(await opener.getAttribute('aria-expanded')).toBe('false')

    await opener.click()
    const sheet = page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
    await sheet.waitFor()
    expect(await opener.getAttribute('aria-expanded')).toBe('true')
    await button({
      within: sheet,
      name: 'Artemis',
    }).click()
    await page.waitForURL(`http://127.0.0.1:${othrys.port()}/titan/${artemis.id}/`)
    await sheet.waitFor({ state: 'detached' })
  },
)

test(
  'the stop in the open Titan’s segment asks first, stops the Titan, and its play resumes it after asking',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: artemis.id,
    })
    const segment = polis({
      page,
      name: 'personal',
    })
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
  'the + makes a new Titan with a free Greek name in the polis picked from the list',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    await button({
      within: page,
      name: 'New Titan or polis',
    }).click()
    const menu = page.getByRole(
      'dialog',
      { name: 'New Titan or polis' },
    )
    const list = menu.getByRole(
      'listbox',
      { name: 'Poleis' },
    )
    await until({
      what: 'the current polis marked in the list',
      check: async () => (await list.getByRole(
        'option',
        { selected: true },
      ).textContent())?.includes('personal') === true,
    })
    const name = (await menu.getByRole(
      'button',
      { name: /^Edit / },
    ).textContent())!.trim()
    const taken = othrys.home().titans.map(titan => titan.name)
    expect(taken).not.toContain(name)

    await menu.getByRole(
      'textbox',
      { name: 'Search poleis' },
    ).fill('wo')
    await menu.getByRole(
      'textbox',
      { name: 'Search poleis' },
    ).press('Enter')
    await button({
      within: menu,
      name: 'Add to work',
    }).click()
    await button({
      within: polis({
        page,
        name: 'work',
      }),
      name,
    }).waitFor()
    await until({
      what: 'the new Titan to be saved in work',
      check: () => othrys.home().titans.some(titan => titan.name === name && titan.polis === 'work'),
    })
  },
)

test(
  'New polis suggests a free city, icon and color, asks for an account, and saves the polis through othrys polis',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    await button({
      within: page,
      name: 'New Titan or polis',
    }).click()
    await button({
      within: page,
      name: 'New polis',
    }).click()
    const form = page.locator('.new-polis')
    const make = button({
      within: form,
      name: 'Make polis',
    })
    await form.getByRole(
      'status',
    ).getByText(
      'Add an account',
      { exact: true },
    )
      .waitFor()
    expect(await make.isDisabled()).toBe(true)
    expect(await button({
      within: form,
      name: 'Edit athens',
    }).count()).toBe(1)
    expect(await form.locator('.icon-picker [data-icon]').first()
      .getAttribute('data-icon')).toBe('polis-owl')
    expect(await form.getByRole(
      'radio',
      { checked: true },
    ).getAttribute('aria-label')).toBe('rose')

    await button({
      within: form,
      name: 'Accounts',
    }).click()
    await form.getByRole(
      'option',
      { name: 'claude:test' },
    ).click()
    await make.click()
    await polis({
      page,
      name: 'athens',
    }).waitFor()
    expect(savedSettings().poleis!.athens).toEqual({
      folders: [],
      accounts: ['claude:test'],
      icon: 'owl',
      color: 'rose',
    })
  },
)

const orderIn = async ({
  page,
  name,
  titans,
}: {
  page: Page
  name: string
  titans: string[]
}) => {
  const buttons = await polis({
    page,
    name,
  }).getByRole('button')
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
    const personal = polis({
      page,
      name: 'personal',
    })
    await button({
      within: personal,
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
    const field = personal.getByLabel('Titan name')
    await field.fill('Artemisia')
    await field.press('Enter')
    await button({
      within: personal,
      name: 'Artemisia',
    }).waitFor()
    await until({
      what: 'the new name to be saved',
      check: () => othrys.home().titans.some(titan => titan.id === artemis.id && titan.name === 'Artemisia'),
    })

    await button({
      within: personal,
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
    await personal.getByLabel('Titan name').press('Enter')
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
  'Titans drag to a new place inside their polis, with the mouse or the keyboard, and the place is saved; a drag never takes one into another polis',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    const ours = [
      'Poseidon',
      'Artemis',
    ]
    const personal = polis({
      page,
      name: 'personal',
    })
    const segment = ({ name }: { name: string }) => button({
      within: personal,
      name,
    })
    await segment({ name: 'Artemis' }).waitFor()
    expect(await orderIn({
      page,
      name: 'personal',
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
      name: 'personal',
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

    const work = polis({
      page,
      name: 'work',
    })
    const away = (await button({
      within: work,
      name: 'Hades',
    }).boundingBox())!
    const into = (await segment({ name: 'Poseidon' }).boundingBox())!
    await page.mouse.move(
      away.x + away.width / 2,
      away.y + away.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      away.x,
      away.y + away.height / 2,
      { steps: 5 },
    )
    await page.mouse.move(
      into.x + 10,
      into.y + into.height / 2,
      { steps: 10 },
    )
    await page.mouse.up()
    await button({
      within: work,
      name: 'Hades',
    }).waitFor()
    expect(await orderIn({
      page,
      name: 'personal',
      titans: [
        ...ours,
        'Hades',
      ],
    })).toEqual(ours)
    expect(othrys.home().titans.find(titan => titan.id === hades.id)?.polis).toBe('work')
  },
)

test(
  'clicking a polis opens the Titan last used there, else its first, and clicking the open one or one without Titans shows its card in Settings',
  async () => {
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    const root = `http://127.0.0.1:${othrys.port()}`
    const personal = polis({
      page,
      name: 'personal',
    })
    const work = polis({
      page,
      name: 'work',
    })
    await button({
      within: personal,
      name: 'Artemis',
    }).click()
    await page.waitForURL(`${root}/titan/${artemis.id}/`)
    await button({
      within: work,
      name: 'Hades',
    }).click()
    await page.waitForURL(`${root}/titan/${hades.id}/`)
    await button({
      within: personal,
      name: 'personal: open Artemis',
    }).click()
    await page.waitForURL(`${root}/titan/${artemis.id}/`)

    await page.setViewportSize({
      width: 1440,
      height: 400,
    })
    await button({
      within: personal,
      name: 'personal: open in Settings',
    }).click()
    await page.waitForURL(`${root}/settings/poleis/#polis-personal`)
    const showsCard = ({ name }: { name: string }) => until({
      what: `the card of ${name} to be scrolled to the top`,
      check: () => page.getByRole(
        'region',
        {
          name,
          exact: true,
        },
      ).evaluate(element => {
        const { top } = element.getBoundingClientRect()

        return top >= 0 && top < innerHeight / 2
      }),
    })
    await showsCard({ name: 'personal' })
    editSettings({
      change: ({ document }) => {
        document.poleis!.empty = {
          folders: [],
          accounts: ['claude:test'],
        }
      },
    })
    await page.getByRole(
      'button',
      { name: 'empty: open in Settings' },
    ).click()
    await showsCard({ name: 'empty' })
  },
)

test(
  'the New polis form adds folders with a + named for screen readers, and the cross on a folder takes only that one away',
  async () => {
    const kept = poseidon.folder({ name: 'kept' })
    const dropped = poseidon.folder({ name: 'dropped' })
    const before = Object.keys(savedSettings().poleis ?? {})
    const page = await openTitan({
      port: othrys.port(),
      titanId: poseidon.id,
    })
    await button({
      within: titanBar({ page }),
      name: 'New Titan or polis',
    }).click()
    const form = page.getByRole(
      'dialog',
      { name: 'New Titan or polis' },
    )
    await button({
      within: form,
      name: 'New polis',
    }).click()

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
      name: 'Make polis',
    }).click()
    await until({
      what: 'the new polis saved with the folder that stayed',
      check: () => {
        const poleis = savedSettings().poleis ?? {}
        const made = Object.keys(poleis).find(name => !before.includes(name))

        return made !== undefined && poleis[made]!.folders.join() === kept
      },
    })
  },
)
