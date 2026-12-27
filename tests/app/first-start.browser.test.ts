// Runs for: apps/web/src/setup, apps/server/setup, apps/server/accounts, apps/server/projects
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { foundHere } from '#setup/found.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

const agents = join(
  homedir(),
  'agents',
)
const signedInMark = join(
  homedir(),
  'claude-signed-in',
)
let othrys: Othrys

const installClaude = ({ signedIn = true }: { signedIn?: boolean } = {}) => {
  mkdirSync(
    agents,
    { recursive: true },
  )
  writeFileSync(
    join(
      agents,
      'claude',
    ),
    `#!/bin/sh
if [ "$1 $2" = "auth login" ]; then touch "${signedInMark}"; exit 0; fi
if [ -f "${signedInMark}" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; exit 1; fi
`,
    { mode: 0o755 },
  )

  if (signedIn) {
    writeFileSync(
      signedInMark,
      '',
    )
  } else {
    rmSync(
      signedInMark,
      { force: true },
    )
  }
}

beforeAll(async () => {
  othrys = await startOthrys()

  for (const name of [
    'shop',
    'blog',
  ]) {
    execFileSync(
      'git',
      [
        'init',
        '--quiet',
        join(
          homedir(),
          'projects',
          name,
        ),
      ],
    )
  }
})

// A computer whose only agent programs are the ones in its own folder, with a home that has no project, or one that no Titan shows.
const openFirstPage = async ({ unlisted }: { unlisted?: string } = {}) => {
  editSettings({
    change: ({ document }) => {
      document.projects = {}
    },
  })
  vi.stubEnv(
    'PATH',
    `${agents}:${dirname(process.execPath)}:/usr/bin:/bin`,
  )
  // A login shell that knows nothing more.
  vi.stubEnv(
    'SHELL',
    '/usr/bin/true',
  )
  const titan = await othrys.titan()

  if (unlisted) {
    await titan.owner({
      args: [
        'project',
        'add',
        join(
          homedir(),
          'projects',
          unlisted,
        ),
      ],
    })
    await titan.owner({
      args: [
        'project',
        'remove',
        unlisted,
      ],
    })
  }

  await until({
    what: 'the server to know the projects of the home',
    check: async () => (await foundHere()).isNew === !unlisted,
  })
  const toldNotNew = Promise.withResolvers<void>()
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    beforeLoad: async ({ page }) => {
      page.on(
        'websocket',
        socket => socket.on(
          'framereceived',
          ({ payload }) => {
            if (payload.includes('"isNew":false')) {
              toldNotNew.resolve()
            }
          },
        ),
      )
    },
  })
  onTestFinished(async () => {
    await page.close()
    vi.unstubAllEnvs()
    rmSync(
      agents,
      {
        recursive: true,
        force: true,
      },
    )
  })
  const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)

  return {
    page,
    toldNotNew: toldNotNew.promise,
    workspace,
    firstStart: workspace.getByRole(
      'region',
      { name: 'This computer' },
    ),
  }
}

test(
  'a missing agent shows its install command and turns ready by itself once it is installed',
  async () => {
    const { firstStart } = await openFirstPage()
    await firstStart.getByText('https://claude.ai/install.sh').waitFor()
    installClaude()
    await firstStart.getByText('Ready').waitFor()
    expect(await firstStart.getByText('https://claude.ai/install.sh').count()).toBe(0)
  },
)

test(
  'the sign-in button signs the agent in on this computer and the page goes on by itself',
  async () => {
    installClaude({ signedIn: false })
    const { firstStart } = await openFirstPage()
    await firstStart.getByText('claude auth login').waitFor()
    await firstStart.getByRole(
      'button',
      { name: 'Sign in: Claude Code' },
    ).click()
    await firstStart.getByText('Ready').waitFor()
  },
)

test(
  'one press adds the found projects and leaves the owner in the message box',
  async () => {
    installClaude()
    const {
      page,
      workspace,
      firstStart,
    } = await openFirstPage()
    await firstStart.getByRole(
      'checkbox',
      { name: 'blog' },
    ).click()
    await firstStart.getByRole(
      'button',
      { name: 'Add shop' },
    ).click()
    await workspace.getByRole(
      'list',
      { name: 'Projects' },
    ).getByRole(
      'listitem',
      {
        name: 'shop',
        exact: true,
      },
    )
      .waitFor()
    await firstStart.waitFor({ state: 'detached' })
    expect(await page.evaluate(() => document.activeElement?.closest('.composer') !== null)).toBe(true)
  },
)

test(
  'a home whose only project is on no Titan shows nothing of the first page',
  async () => {
    installClaude({ signedIn: false })
    const {
      page,
      toldNotNew,
      workspace,
      firstStart,
    } = await openFirstPage({ unlisted: 'shop' })
    await workspace.getByText('What are we working on?').waitFor()
    await toldNotNew
    await nextFrames({
      page,
      count: 2,
    })
    expect(await firstStart.count()).toBe(0)
  },
)
