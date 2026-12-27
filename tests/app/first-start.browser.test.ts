// Runs for: apps/web/src/setup, apps/server/setup, apps/server/accounts, apps/server/projects
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { openTitan } from '../setup/browser/page.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

const agents = join(
  homedir(),
  'agents',
)
let othrys: Othrys

const installClaude = () => {
  mkdirSync(
    agents,
    { recursive: true },
  )
  writeFileSync(
    join(
      agents,
      'claude',
    ),
    '#!/bin/sh\necho \'{"loggedIn":true}\'\n',
    { mode: 0o755 },
  )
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

// A computer whose only agent programs are the ones in its own folder.
const openFirstPage = async () => {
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
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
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
    expect(await firstStart.getByText('Install:').count()).toBe(0)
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
