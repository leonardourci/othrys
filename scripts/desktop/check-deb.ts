import { spawn, execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const START_TIMEOUT_MS = 180_000
const POLL_MS = 500
const DEBUG_PORT = 9222
const CLEANUP_TIMEOUT_MS = 5_000
const CONNECT_TIMEOUT_MS = 1_000
const SERVICE_REMOVAL_TIMEOUT_MS = 30_000
const DESKTOP_PORT = '47891'
const output = process.env.RUNNER_TEMP

if (!output || process.platform !== 'linux') {
  throw new Error('Usage: run check-deb.ts on a disposable Linux CI runner')
}

const home = join(
  output,
  'deb-home',
)
await mkdir(
  home,
  { recursive: true },
)
await writeFile(
  join(
    home,
    'keep',
  ),
  'owner data',
)
const log = join(
  output,
  'deb-proof.json',
)
const runnerProof = join(
  output,
  'deb-runner.txt',
)

const installedOthrys = ({ args }: { args: string[] }) => execFileSync(
  '/opt/othrys/Othrys',
  [
    '/opt/othrys/resources/app/server/dist/cli/othrys.js',
    ...args,
  ],
  {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OTHRYS_HOME: home,
    },
    encoding: 'utf8',
    timeout: SERVICE_REMOVAL_TIMEOUT_MS,
  },
)

// The app runs the server, and so the runner, with its own program instead of Node.
async function proveRunner() {
  const path = join(
    home,
    'settings.json',
  )
  const settings = JSON.parse(await readFile(
    path,
    'utf8',
  )) as Record<string, Record<string, unknown>>
  await writeFile(
    path,
    JSON.stringify({
      ...settings,
      accounts: {},
      dispatch: {
        ...settings.dispatch,
        main: undefined,
        default: [
          {
            harness: 'agent',
            account: 'agent:parent',
            model: 'any',
          },
        ],
      },
      global: {
        ...settings.global,
        agents: {
          parent: {
            label: 'Parent',
            command: [
              '/bin/sh',
              '-c',
              `cat > /dev/null; readlink /proc/$PPID/exe > "${runnerProof}"; tr '\\0' ' ' < /proc/$PPID/cmdline >> "${runnerProof}"; echo Done`,
            ],
            models: ['any'],
          },
        },
      },
    }),
  )
  installedOthrys({
    args: [
      'send',
      '--text',
      'Say who runs you',
    ],
  })
  const deadline = Date.now() + CLEANUP_TIMEOUT_MS * 6
  let parent = ''

  while (!parent.includes('--version') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(
      resolve,
      POLL_MS,
    ))
    parent = await readFile(
      runnerProof,
      'utf8',
    ).catch(() => '')
  }

  assert.match(
    parent,
    /^\/opt\/othrys\/Othrys\n.*runner\/program\.js --version/,
  )
  console.log(`Verified an agent in the runner: ${parent.trim()}`)
}

const app = spawn(
  '/opt/othrys/Othrys',
  [`--remote-debugging-port=${DEBUG_PORT}`],
  {
    env: {
      ...process.env,
      OTHRYS_HOME: home,
      OTHRYS_DESKTOP_PORT: DESKTOP_PORT,
    },
    stdio: 'inherit',
  },
)
let verified = false
let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined

try {
  const deadline = Date.now() + START_TIMEOUT_MS

  while (Date.now() < deadline && !browser) {
    if (app.exitCode !== null) {
      throw new Error(`Othrys exited before showing its page: ${app.exitCode}`)
    }

    try {
      browser = await chromium.connectOverCDP(
        `http://127.0.0.1:${DEBUG_PORT}`,
        { timeout: CONNECT_TIMEOUT_MS },
      )
    } catch {
      await new Promise(resolve => setTimeout(
        resolve,
        POLL_MS,
      ))
    }
  }

  assert(
    browser,
    'Othrys did not expose its window',
  )
  const context = browser.contexts()[0]
  const page = context.pages()[0] ?? await context.waitForEvent(
    'page',
    { timeout: START_TIMEOUT_MS },
  )
  await page.waitForURL(
    `http://127.0.0.1:${DESKTOP_PORT}/**`,
    { timeout: START_TIMEOUT_MS },
  )
  await page.locator('body').waitFor()
  await page.waitForFunction(
    () => document.body.innerText.includes('What are we working on?'),
    undefined,
    { timeout: START_TIMEOUT_MS },
  )
  await page.screenshot({
    path: join(
      output,
      'deb-window.png',
    ),
  })
  const renderers: {
    pid: string
    command: string
    executable: string
    status: string
    namespace: string
  }[] = []
  const parentNamespace = execFileSync(
    'sudo',
    [
      'readlink',
      `/proc/${app.pid}/ns/user`,
    ],
    {
      encoding: 'utf8',
      timeout: CLEANUP_TIMEOUT_MS,
    },
  ).trim()

  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue
    }

    try {
      const command = await readFile(
        `/proc/${pid}/cmdline`,
        'utf8',
      )

      if (!command.includes('--type=renderer')) {
        continue
      }

      const executable = execFileSync(
        'sudo',
        [
          'readlink',
          `/proc/${pid}/exe`,
        ],
        {
          encoding: 'utf8',
          timeout: CLEANUP_TIMEOUT_MS,
        },
      ).trim()

      if (executable !== '/opt/othrys/Othrys') {
        continue
      }

      assert(!command.includes('--no-sandbox'))
      const status = await readFile(
        `/proc/${pid}/status`,
        'utf8',
      )
      assert.match(
        status,
        /NoNewPrivs:\s+1/,
      )
      assert.match(
        status,
        /Seccomp:\s+2/,
      )
      const namespace = execFileSync(
        'sudo',
        [
          'readlink',
          `/proc/${pid}/ns/user`,
        ],
        {
          encoding: 'utf8',
          timeout: CLEANUP_TIMEOUT_MS,
        },
      ).trim()
      assert.notEqual(
        namespace,
        parentNamespace,
      )
      renderers.push({
        pid,
        command,
        executable,
        status,
        namespace,
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
  }

  assert(
    renderers.length > 0,
    'No sandboxed renderer found',
  )
  const label = execFileSync(
    'sudo',
    [
      'cat',
      `/proc/${app.pid}/attr/current`,
    ],
    {
      encoding: 'utf8',
      timeout: CLEANUP_TIMEOUT_MS,
    },
  )

  if (process.env.RESTRICT_USERNS === '1') {
    assert.match(
      label,
      /othrys-desktop/,
    )
    assert.equal(
      (await readFile(
        '/proc/sys/kernel/apparmor_restrict_unprivileged_userns',
        'utf8',
      )).trim(),
      '1',
    )
  }

  await writeFile(
    log,
    JSON.stringify(
      {
        url: page.url(),
        label,
        parentNamespace,
        renderers,
      },
      null,
      2,
    ),
  )
  await page.getByRole(
    'button',
    {
      name: 'Settings',
      exact: true,
    },
  ).click()
  await page.getByRole(
    'navigation',
    { name: 'Settings sections' },
  ).getByText(
    'About',
    { exact: true },
  )
    .click()
  const about = page.getByRole(
    'region',
    { name: 'About Othrys' },
  )
  const guidance = about.locator('p').filter({ hasText: 'To update a Debian package' })
  await guidance.waitFor()

  for (const colorScheme of [
    'light',
    'dark',
  ] as const) {
    await page.emulateMedia({ colorScheme })

    for (const width of [
      1200,
      390,
    ]) {
      await page.setViewportSize({
        width,
        height: 850,
      })
      await page.screenshot({
        path: join(
          output,
          `deb-about-${colorScheme}-${width}.png`,
        ),
      })
      await guidance.evaluate(element => {
        element.setAttribute(
          'hidden',
          '',
        )
      })
      await page.screenshot({
        path: join(
          output,
          `deb-about-previous-content-${colorScheme}-${width}.png`,
        ),
      })
      await guidance.evaluate(element => {
        element.removeAttribute('hidden')
      })
    }
  }

  await proveRunner()
  verified = true
  console.log(`Verified Othrys page and ${renderers.length} sandboxed renderer(s); evidence: ${log}`)
} catch (error) {
  console.error(
    'Debian desktop proof failed',
    error,
  )
  throw error
} finally {
  app.kill('SIGTERM')

  if (browser) {
    await Promise.race([
      browser.close().catch(console.error),
      new Promise(resolve => setTimeout(
        resolve,
        CLEANUP_TIMEOUT_MS,
      )),
    ])
  }

  try {
    execFileSync(
      '/opt/othrys/Othrys',
      [
        '/opt/othrys/resources/app/server/dist/cli/othrys.js',
        'setup',
        '--remove',
      ],
      {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          OTHRYS_HOME: home,
        },
        timeout: SERVICE_REMOVAL_TIMEOUT_MS,
        stdio: 'inherit',
      },
    )
  } catch (error) {
    if (verified) {
      process.exitCode = 1
    }

    console.error(
      'Could not remove the trial service',
      error,
    )
  }
}
