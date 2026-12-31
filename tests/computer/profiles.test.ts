// Runs for: apps/server/computer
// Holds: that a new browser window opens in the profile the agent names, and that an agent that names none hears which there are.
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, removeBrowser, writeBrowserProfiles, writeBrowserState, type askComputer } from '../setup/computer.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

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
let agents: ReturnType<typeof agentsAtWork>
let computer: ReturnType<typeof askComputer>

const showWindows = ({
  windows,
  profiles = {
    [HOME.window_id]: HOME_NAME,
    [WORK.window_id]: WORK_NAME,
  },
}: {
  windows: (typeof HOME)[]
  profiles?: Record<number, string>
}) => {
  driver.windows({ windows })
  driver.write({
    name: 'profiles',
    text: JSON.stringify(profiles),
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
  agents = agentsAtWork({
    othrys,
    titan: await othrys.titan(),
  });
  ({ computer } = await agents.start({ key: 'browses' }))
  showWindows({
    windows: [
      HOME,
      WORK,
    ],
  })
  await computer.tool({
    name: 'apps',
    args: { select: 1369 },
  })
})

afterEach(() => {
  agents.endTurns()
  removeBrowser({ browser: BROWSER })
})

const open = ({ profile }: { profile?: string } = {}) => computer.tool({
  name: 'window',
  args: {
    new: true,
    profile,
  },
})

const opensNothing = async ({
  profile,
  told,
}: {
  profile?: string
  told: string
}) => {
  await expect(open({ profile })).resolves.toMatchObject({
    isError: true,
    text: expect.stringContaining(told),
  })
  expect(driver.hands()).toEqual([])
}

for (const {
  profile,
  name,
} of [
    {
      profile: 'ana',
      name: HOME_NAME,
    },
    {
      profile: HOME_NAME,
      name: HOME_NAME,
    },
    {
      profile: 'ACME',
      name: WORK_NAME,
    },
  ]) {
  test(
    `a new window opens in the profile the agent calls ${profile}, whichever window is in front`,
    async () => {
      await expect(open({ profile })).resolves.toMatchObject({ isError: false })
      expect(driver.hands()).toEqual([expect.objectContaining({ name: 'press_key' })])
      await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({
        isError: false,
        text: expect.stringContaining(`New Tab - Google Chrome - ${name}`),
      })
    },
  )
}

test(
  'without a name, or with one that fits no profile, nothing opens and the agent hears the names',
  async () => {
    const told = `${CHROME} has these profiles: ${HOME_NAME}, ${WORK_NAME}.`
    await opensNothing({ told })
    await opensNothing({
      profile: 'School',
      told,
    })
  },
)

test(
  'a name that fits two profiles opens nothing',
  async () => {
    writeBrowserProfiles({
      browser: BROWSER,
      profiles: {
        Default: {
          name: 'Home',
          gaia_given_name: 'Ana',
        },
        'Profile 1': {
          name: WORK_NAME,
          gaia_given_name: 'Ana',
        },
      },
    })
    await opensNothing({
      profile: 'Ana',
      told: `${HOME_NAME}, Ana (${WORK_NAME})`,
    })
  },
)

test(
  'a browser with one profile opens a window without a name, or with its own, and in no other',
  async () => {
    writeBrowserProfiles({
      browser: BROWSER,
      profiles: { Default: { name: 'Home' } },
    })
    await opensNothing({
      profile: WORK_NAME,
      told: `${CHROME} has these profiles: Home.`,
    })
    await expect(open()).resolves.toMatchObject({ isError: false })
    await expect(open({ profile: 'Home' })).resolves.toMatchObject({ isError: false })
  },
)

test(
  'a browser whose profiles cannot be read opens a window, but none by a name',
  async () => {
    for (const text of [
      '{"profile":{}}',
      '{"profile":',
    ]) {
      writeBrowserState({
        browser: BROWSER,
        text,
      })
      driver.clear()
      await opensNothing({
        profile: WORK_NAME,
        told: 'knows no profiles',
      })
      await expect(open()).resolves.toMatchObject({ isError: false })
    }
  },
)

for (const {
  what,
  title = WORK.title,
  profile = WORK_NAME,
} of [
    { what: 'of another profile' },
    {
      what: 'whose page calls itself by the named one',
      title: `Payroll - Google Chrome - ${HOME_NAME}`,
    },
    {
      what: 'whose title ends its row of the list early',
      title: `Payroll - Google Chrome - ${HOME_NAME}" [`,
    },
    {
      what: 'of a profile whose name ends like the named one',
      profile: `Team - ${HOME_NAME}`,
    },
  ]) {
  test(
    `a window ${what} does not get the keys`,
    async () => {
      writeBrowserProfiles({
        browser: BROWSER,
        profiles: {
          Default: { name: HOME_NAME },
          'Profile 1': { name: WORK_NAME },
          'Profile 2': { name: `Team - ${HOME_NAME}` },
        },
      })
      showWindows({
        windows: [
          {
            ...WORK,
            title,
          },
        ],
        profiles: { [WORK.window_id]: profile },
      })
      driver.write({
        name: 'elements',
        text: JSON.stringify([
          {
            element_index: 0,
            role: 'AXWindow',
            title: `${title} - Google Chrome - ${profile}`,
          },
        ]),
      })
      await opensNothing({
        profile: HOME_NAME,
        told: `No window of the profile ${HOME_NAME} is open`,
      })
    },
  )
}

test(
  'an agent whose task is about an open window sees it in any profile',
  async () => {
    for (const { title } of [
      HOME,
      WORK,
    ]) {
      await computer.tool({
        name: 'window',
        args: { titled: title },
      })
      await expect(computer.tool({ name: 'computer' })).resolves.toMatchObject({
        isError: false,
        pictures: 1,
      })
    }
  },
)
