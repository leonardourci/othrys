// The home every picture of the site is taken in: made-up projects, tasks, accounts and pull requests, with agents that replay a script.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { answerQuota } from '#test-setup/quota.ts'
import { fakeGithubTools } from '#test-setup/github.ts'
import { editSettings, savedSettings } from '#test-setup/settings-file.ts'
import { workerLine } from '#test-setup/worker-log.ts'
import { startOthrys, type Othrys, type Titan } from '#test-setup/othrys.ts'

export const RAW_PICTURES = join(
  import.meta.dirname,
  '../../../apps/.build/site-pictures',
)
export const THEMES = [
  'light',
  'dark',
] as const
export const SCREENS = {
  computer: {
    width: 1120,
    height: 700,
    scale: 1.6,
  },
  phone: {
    width: 390,
    height: 760,
    scale: 2,
  },
} as const
const PAGE_LIMIT_MS = 15_000
export const PI_ACCOUNT = 'pi:test'
const PROJECTS = [
  'storefront',
  'billing-api',
]
const LEVEL_MODELS = {
  premium: {
    effort: 'high',
    models: [
      {
        harness: 'claude',
        model: 'opus',
      },
    ],
  },
  hard: {
    effort: 'high',
    models: [
      {
        harness: 'claude',
        model: 'opus',
      },
      { harness: 'codex' },
    ],
  },
  medium: {
    effort: 'medium',
    models: [
      { harness: 'codex' },
      {
        harness: 'claude',
        model: 'sonnet',
      },
    ],
  },
  simple: {
    effort: 'low',
    models: [
      {
        harness: 'claude',
        model: 'haiku',
      },
    ],
  },
}
const STATUS_QUESTION = 'Where do things stand?'
const STATUS_ANSWER = `Four tasks are running in two projects.

- **Product search** has a pull request, and all its checks passed.
- **Saved cards** and **rate limits** are being built.
- **Invoice export** has a first version.

Nothing needs you right now.`

export type Theme = typeof THEMES[number]
export type Screen = keyof typeof SCREENS
type Harness = 'claude' | 'codex' | 'pi'
type PlannedTurn = ReturnType<Othrys['claude']['plan']>

interface NewTask {
  key: string
  title: string
  brief: string
  project: string
  harness: Harness
  partial?: string
  tool?: {
    name: string
    input: Record<string, unknown>
  }
}

export const pause = ({ ms }: { ms: number }) => new Promise(resolve => setTimeout(
  resolve,
  ms,
))

const folderIn = ({ name }: { name: string }) => {
  const path = join(
    process.env.TMPDIR!,
    name,
  )
  mkdirSync(
    path,
    { recursive: true },
  )

  return path
}

function savePullRequest({
  repo,
  number,
  ...answer
}: {
  repo: string
  number: number
} & Record<string, unknown>) {
  writeFileSync(
    join(
      folderIn({ name: `github/acme/${repo}` }),
      `${number}.json`,
    ),
    JSON.stringify({
      state: 'open',
      runs: [number],
      ...answer,
    }),
  )
}

function addAccounts() {
  editSettings({
    change: ({ document }) => {
      document.accounts['claude:test']!.label = 'Personal'
      document.accounts['codex:test']!.label = 'Personal'
      document.accounts['claude:team'] = {
        provider: 'claude',
        folder: folderIn({ name: 'claude-team' }),
        label: 'Team',
      }
      document.accounts[PI_ACCOUNT] = {
        provider: 'pi',
        folder: process.env.PI_CODING_AGENT_DIR!,
        label: 'Pi',
      }
      document.dispatch.levels = Object.fromEntries(Object.entries(LEVEL_MODELS).map(([
        level,
        {
          effort,
          models,
        },
      ]) => [
        level,
        {
          ...document.dispatch.levels[level],
          effort,
          models,
        },
      ]))
      document.poleis = {
        studio: {
          folders: [],
          accounts: Object.keys(document.accounts),
          icon: 'temple',
          color: 'teal',
        },
      }

      for (const titan of Object.values(document.titans)) {
        titan.polis = 'studio'
        titan.name = 'Rhea'
        titan.icon = 'rhea'
      }
    },
  })
  const { accounts } = savedSettings()
  answerQuota({
    login: accounts['claude:test']!.folder,
    answer: 'even',
  })
  answerQuota({
    login: accounts['claude:team']!.folder,
    answer: 'week-only',
  })
  answerQuota({
    login: accounts['codex:test']!.folder,
    answer: 'codex-week',
  })
}

export const isReport = ({ text }: { text: string }) => text.includes('<othrys-context>Since your last turn')

export async function madeUpHome() {
  process.env.OTHRYS_FAKE_GITHUB = folderIn({ name: 'github' })
  Object.assign(
    process.env,
    fakeGithubTools({ answers: 'gh-answers.mjs' }),
  )
  const othrys = await startOthrys()
  const titan = await othrys.titan({
    id: 'default',
    create: false,
  })
  const turns = new Map<string, PlannedTurn>()
  addAccounts()

  // Titan is quiet about every report no scene has words for.
  const keepQuiet = () => othrys.claude.plan({
    titan: titan.id,
    match: isReport,
    reply: 'NO_REPLY',
    repeat: true,
  })
  let quiet = keepQuiet()

  // The first plan that fits wins, so Titan's words always go before its silence.
  const planTitan = ({ ...turn }: Parameters<Othrys['claude']['plan']>[0]) => {
    quiet.stop()
    const planned = othrys.claude.plan({
      titan: titan.id,
      ...turn,
    })
    quiet = keepQuiet()

    return planned
  }

  for (const name of PROJECTS) {
    await titan.owner({
      args: [
        'project',
        'add',
        titan.folder({ name }),
      ],
    })
  }

  const addTask = async ({
    key,
    title,
    brief,
    project,
    harness,
    partial = 'I read the code and wrote a plan.',
    tool,
  }: NewTask) => {
    if (harness !== 'pi') {
      turns.set(
        key,
        othrys[harness].plan({
          match: ({ text }) => text.includes(brief),
          hold: true,
          partial,
          tool: tool && {
            id: `toolu_${key}`,
            ...tool,
          },
        }),
      )
    }

    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        key,
        '--title',
        title,
        '--brief',
        brief,
        '--project',
        project,
        '--harness',
        harness,
      ],
    })
  }

  await addTask({
    key: 'csv',
    title: 'Export invoices as CSV',
    brief: 'One row for each line of an invoice.',
    project: 'billing-api',
    harness: 'pi',
  })
  await workerLine({
    titan,
    key: 'csv',
    line: 'waiting: the sample files from accounting',
  })
  await addTask({
    key: 'limits',
    title: 'Add rate limits per key',
    brief: 'Answer 429 with the time to wait.',
    project: 'billing-api',
    harness: 'claude',
    tool: {
      name: 'Bash',
      input: { command: 'pnpm test' },
    },
  })
  await addTask({
    key: 'cards',
    title: 'Add saved cards to checkout',
    brief: 'Show the last four digits only.',
    project: 'storefront',
    harness: 'codex',
  })
  await addTask({
    key: 'search',
    title: 'Speed up product search',
    brief: 'Cache the index and load the results page by page.',
    project: 'storefront',
    harness: 'claude',
    partial: 'The pull request is open and every check passed. I am reading the review comments now.',
    tool: {
      name: 'Edit',
      input: { file_path: 'src/search.ts' },
    },
  })
  savePullRequest({
    repo: 'storefront',
    number: 214,
    title: 'Speed up product search',
    checks: '9 passed, 0 failed, 9 total',
  })
  await titan.owner({
    args: [
      'link',
      'search',
      '--url',
      'https://github.com/acme/storefront/pull/214',
    ],
  })
  await titan.owner({
    args: [
      'task',
      'refresh-links',
      'search',
    ],
  })
  planTitan({
    match: ({ text }) => text.includes(STATUS_QUESTION),
    reply: STATUS_ANSWER,
  })
  await titan.chat({ text: STATUS_QUESTION })

  return {
    othrys,
    titan,
    turns,
    addTask,
    planTitan,
    savePullRequest,
  }
}

export type MadeUpHome = Awaited<ReturnType<typeof madeUpHome>>

export const openBrowser = () => chromium.launch({
  headless: true,
  args: [
    '--use-mock-keychain',
    '--password-store=basic',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
  ],
})

export async function openView({
  browser,
  othrys,
  titan,
  screen,
  theme,
  tall,
  beforeLoad,
}: {
  browser: Browser
  othrys: Othrys
  titan: Titan
  screen: Screen
  theme: Theme
  tall?: number
  beforeLoad?({ page }: { page: Page }): Promise<void>
}) {
  const {
    width,
    height,
    scale,
  } = SCREENS[screen]
  const isPhone = screen === 'phone'
  const context = await browser.newContext({
    viewport: {
      width,
      height: tall ?? height,
    },
    hasTouch: isPhone,
    isMobile: isPhone,
    deviceScaleFactor: scale,
    colorScheme: theme,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(PAGE_LIMIT_MS)
  await beforeLoad?.({ page })
  await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)
  await page.getByText('Nothing needs you right now.').first()
    .waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  return {
    screen,
    theme,
    page,
    workspace: page.locator('[data-titan-workspace][data-active=true]'),
  }
}
