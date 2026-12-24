import type { Locator, Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { openTitan } from './page.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const LAPTOP = {
  width: 1280,
  height: 800,
}
const NARROW_DESKTOP = {
  width: 900,
  height: 800,
}
// Not one of the names a new Titan picks at random, so no other Titan of the run can share it.
const UNIQUE_NAME = 'Agrotera'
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
    await rename({
      titan: artemis,
      name: UNIQUE_NAME,
    })
    onTestFinished(() => rename({
      titan: artemis,
      name: 'Artemis',
    }))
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
      name: UNIQUE_NAME,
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
      name: UNIQUE_NAME,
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

    await menu.getByLabel('Find a polis').fill('wo')
    await menu.getByLabel('Find a polis').press('Enter')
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
