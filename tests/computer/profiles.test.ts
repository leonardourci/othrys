// Runs for: apps/server/computer
// Holds: that an agent opens and sees browser windows only in the profile their owner chose for agents.
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { agentsAtWork, fakeDriver, removeBrowser, writeBrowserProfiles, writeBrowserState, type askComputer } from '../setup/computer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

const CHROME = 'Google Chrome'
const BROWSER = 'Google/Chrome'
const HOME = {
  window_id: 40,
  // KEEP: A page may end its title with the name of another profile.
  title: 'Garden of Ana - Acme',
}
const WORK = {
  window_id: 41,
  title: 'Payroll of Acme',
}
const HOME_NAME = 'Ana (Home)'
const WORK_NAME = 'Acme'

const driver = fakeDriver()
let othrys: Othrys
let titan: Titan
let agents: ReturnType<typeof agentsAtWork>
let computer: ReturnType<typeof askComputer>

const select = () => computer.tool({
  name: 'apps',
  args: { select: 1369 },
})

const keepClosed = async ({ entries }: { entries: string[] }) => {
  editSettings({
    change: ({ document }) => {
      document.global.neverOpen = entries
    },
  })
  await until({
    what: 'the list to count',
    check: async () => {
      const { neverOpen } = await titan.owner({ args: ['computer'] })

      return JSON.stringify(neverOpen) === JSON.stringify(entries)
    },
  })
}

const keepChoice = async ({ profile }: { profile?: string }) => {
  editSettings({
    change: ({ document }) => {
      document.global.agentProfiles = profile ? { [CHROME]: profile } : {}
    },
  })
  await until({
    what: 'the choice to count',
    check: async () => {
      const { agentProfiles } = await titan.owner({ args: ['computer'] })

      return (agentProfiles as Record<string, string>)[CHROME] === profile
    },
  })
}

const choose = async ({ profile }: { profile: string }) => {
  await keepChoice({ profile })
  await select()
}

const showWindows = ({ windows }: { windows: (typeof HOME)[] }) => {
  driver.windows({ windows })
  driver.write({
    name: 'profiles',
    text: JSON.stringify({
      [HOME.window_id]: HOME_NAME,
      [WORK.window_id]: WORK_NAME,
    }),
  })
}

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(async () => {
  driver.clear()
  writeBrowserProfiles({
    browser: BROWSER,
    profiles: {
      Default: {
        name: 'Home',
        gaia_name: 'Ana Souza',
        gaia_given_name: 'Ana',
      },
      'Profile 1': { name: WORK_NAME },
    },
  })
  titan = await othrys.titan()
  agents = agentsAtWork({
    othrys,
    titan,
  });
  ({ computer } = await agents.start({ key: 'browses' }))
  showWindows({
    windows: [
      HOME,
      WORK,
    ],
  })
  await select()
})

afterEach(async () => {
  agents.endTurns()
  await keepChoice({})
  removeBrowser({ browser: BROWSER })
})

const open = () => computer.tool({
  name: 'window',
  args: { new: true },
})

const openTitled = async ({ title }: { title: string }) => {
  await computer.tool({
    name: 'window',
    args: { titled: title },
  })

  return await computer.tool({ name: 'computer' })
}

test(
  'with several profiles and none chosen, nothing opens and no window is shown',
  async () => {
    const { browsers } = await titan.owner({ args: ['computer'] })
    expect(browsers).toEqual([
      {
        app: CHROME,
        profiles: [
          {
            id: 'Default',
            name: HOME_NAME,
          },
          {
            id: 'Profile 1',
            name: WORK_NAME,
          },
        ],
      },
    ])
    await expect(open()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('has several profiles'),
    })
    expect(driver.hands()).toEqual([])
    await expect(openTitled(HOME)).resolves.toMatchObject({
      isError: true,
      pictures: 0,
      text: expect.stringContaining('has several profiles'),
    })
  },
)

for (const {
  profile,
  name,
} of [
    {
      profile: 'Default',
      name: HOME_NAME,
    },
    {
      profile: 'Profile 1',
      name: WORK_NAME,
    },
  ]) {
  test(
    `a new window opens in the chosen profile ${name}, whichever window is in front`,
    async () => {
      await choose({ profile })
      await expect(open()).resolves.toMatchObject({ isError: false })
      expect(driver.hands()).toEqual([expect.objectContaining({ name: 'press_key' })])
      await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({
        isError: false,
        text: expect.stringContaining(`New Tab - Google Chrome - ${name}`),
      })
    },
  )
}

test(
  'a browser with one profile opens a window without a choice',
  async () => {
    writeBrowserProfiles({
      browser: BROWSER,
      profiles: { Default: { name: 'Home' } },
    })
    await expect(open()).resolves.toMatchObject({ isError: false })
    expect(driver.hands()).toEqual([expect.objectContaining({ name: 'press_key' })])
  },
)

test(
  'a browser whose list of profiles cannot be read stays closed, and Settings leaves it out',
  async () => {
    await choose({ profile: 'Default' })

    for (const text of [
      '{"profile":{}}',
      '{"profile":',
    ]) {
      writeBrowserState({
        browser: BROWSER,
        text,
      })
      await expect(open()).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining('could not be read'),
      })
      expect(driver.hands()).toEqual([])
      await expect(openTitled(HOME)).resolves.toMatchObject({
        isError: true,
        pictures: 0,
      })
      await expect(titan.owner({ args: ['computer'] })).resolves.toMatchObject({ browsers: [] })
    }
  },
)

test(
  'the owner hears when a profile is chosen anywhere but on the page',
  async () => {
    await choose({ profile: 'Profile 1' })
    await until({
      what: 'the line about the profile',
      check: () => {
        const { titanMessages = [] } = loadTitan({ titanId: titan.id }).state

        return titanMessages.some(({ text }) => text.includes(`${WORK_NAME} in ${CHROME}`))
      },
    })
  },
)

test(
  'a chosen profile that no longer exists counts as none chosen',
  async () => {
    await choose({ profile: 'Profile 9' })
    await expect(open()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('has several profiles'),
    })
    expect(driver.hands()).toEqual([])
  },
)

test(
  'a window whose title fits two profiles stays closed',
  async () => {
    writeBrowserProfiles({
      browser: BROWSER,
      profiles: {
        Default: { name: 'Home' },
        'Profile 1': { name: WORK_NAME },
        'Profile 2': { name: `Team - ${WORK_NAME}` },
      },
    })
    await choose({ profile: 'Profile 1' })
    driver.windows({
      windows: [
        HOME,
        WORK,
      ],
    })
    driver.write({
      name: 'profiles',
      text: JSON.stringify({
        [HOME.window_id]: 'Home',
        [WORK.window_id]: `Team - ${WORK_NAME}`,
      }),
    })
    await expect(openTitled({ title: 'Payroll' })).resolves.toMatchObject({
      isError: true,
      pictures: 0,
      text: expect.stringContaining('not surely in the profile'),
    })
  },
)

test(
  'without a window of the chosen profile nothing opens, and the agent hears which one is missing',
  async () => {
    const told = {
      isError: true,
      text: expect.stringContaining(`only the profile ${HOME_NAME}`),
    }
    await choose({ profile: 'Default' })
    showWindows({ windows: [WORK] })
    await expect(open()).resolves.toMatchObject(told)
    expect(driver.hands()).toEqual([])

    showWindows({ windows: [] })
    await expect(computer.tool({
      name: 'apps',
      args: { launch: CHROME },
    })).resolves.toMatchObject(told)
    expect(driver.launched()).toEqual([])
  },
)

test(
  'a window of another profile stays closed, also when its page calls itself by the chosen one',
  async () => {
    await choose({ profile: 'Default' })
    await expect(openTitled(HOME)).resolves.toMatchObject({
      isError: false,
      pictures: 1,
    })

    const posing = {
      ...WORK,
      title: `Payroll - Google Chrome - ${HOME_NAME}`,
    }

    for (const window of [
      WORK,
      posing,
    ]) {
      showWindows({
        windows: [
          HOME,
          window,
        ],
      })
      const seen = await openTitled({ title: 'Payroll' })
      expect(seen).toMatchObject({
        isError: true,
        pictures: 0,
        text: expect.stringContaining('not surely in the profile'),
      })
      expect(seen.text).not.toContain('Payroll')
    }
  },
)

test(
  'a window of another profile stays closed when its title ends the row of the list early',
  async () => {
    await choose({ profile: 'Default' })
    const title = `Payroll - Google Chrome - ${HOME_NAME}" [`
    showWindows({
      windows: [
        HOME,
        {
          ...WORK,
          title,
        },
      ],
    })
    driver.write({
      name: 'elements',
      text: JSON.stringify([
        {
          element_index: 0,
          role: 'AXWindow',
          title: `${title} - Google Chrome - ${WORK_NAME}`,
        },
      ]),
    })
    await expect(openTitled({ title: 'Payroll' })).resolves.toMatchObject({
      isError: true,
      pictures: 0,
      text: expect.stringContaining('not surely in the profile'),
    })
  },
)

test(
  'a changed choice counts at the next step, also in the window an agent is working in',
  async () => {
    await choose({ profile: 'Default' })
    await openTitled(HOME)
    const press = () => computer.act({ actions: [{ key: 'pagedown' }] })
    await expect(press()).resolves.toMatchObject({ isError: false })
    await keepChoice({ profile: 'Profile 1' })
    await expect(press()).resolves.toMatchObject({ isError: true })
    expect(driver.steps()).toHaveLength(1)
  },
)

test(
  'a key pressed before the first look does not reach a window of another profile',
  async () => {
    await choose({ profile: 'Default' })

    const press = async ({ title }: { title: string }) => {
      await computer.tool({
        name: 'window',
        args: { titled: title },
      })

      return await computer.act({ actions: [{ key: 'pagedown' }] })
    }

    await expect(press(WORK)).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('not surely in the profile'),
    })
    expect(driver.steps()).toEqual([])
    await expect(press(HOME)).resolves.toMatchObject({ isError: false })
    expect(driver.steps()).toHaveLength(1)
  },
)

test(
  'a picture alone of a window in another profile is not shown either',
  async () => {
    await choose({ profile: 'Default' })
    // KEEP: With a site on the list a look without rows is refused for its missing address already.
    await keepClosed({ entries: [] })

    try {
      await select()
      await openTitled(WORK)
      await expect(computer.tool({
        name: 'computer',
        args: { image_only: true },
      })).resolves.toMatchObject({
        isError: true,
        pictures: 0,
        text: expect.stringContaining('not surely in the profile'),
      })
    } finally {
      await keepClosed({
        entries: [
          'passwords',
          'banks',
        ],
      })
    }
  },
)
