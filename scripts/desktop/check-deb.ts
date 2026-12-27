import { spawn, execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, readlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const START_TIMEOUT_MS = 180_000
const POLL_MS = 500
const DEBUG_PORT = 9222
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
const app = spawn(
  '/opt/othrys/Othrys',
  [`--remote-debugging-port=${DEBUG_PORT}`],
  {
    env: {
      ...process.env,
      OTHRYS_HOME: home,
      OTHRYS_DESKTOP_PORT: '47891',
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
        { timeout: 1000 },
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
    'http://127.0.0.1:47891/**',
    { timeout: START_TIMEOUT_MS },
  )
  await page.locator('body').waitFor()
  await page.waitForFunction(
    () => document.body.innerText.includes('Othrys'),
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
    status: string
    namespace: string
  }[] = []
  const parentNamespace = await readlink(`/proc/${app.pid}/ns/user`)

  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue
    }

    try {
      const command = await readFile(
        `/proc/${pid}/cmdline`,
        'utf8',
      )

      if (!command.startsWith('/opt/othrys/Othrys\0') || !command.includes('--type=renderer')) {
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
          timeout: 5000,
        },
      ).trim()
      assert.notEqual(
        namespace,
        parentNamespace,
      )
      renderers.push({
        pid,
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
  const label = await readFile(
    `/proc/${app.pid}/attr/current`,
    'utf8',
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
  verified = true
  console.log(`Verified Othrys page and ${renderers.length} sandboxed renderer(s); evidence: ${log}`)
} finally {
  if (browser) {
    const session = await browser.newBrowserCDPSession()
    await session.send('Browser.close').catch(() => {})
    await browser.close().catch(console.error)
  }

  app.kill('SIGTERM')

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
        timeout: 30_000,
        stdio: 'inherit',
      },
    )
  } catch (error) {
    if (verified) {
      process.exitCode = 1
    }

    console.error(
      'Could not remove the trial service after the failed proof',
      error,
    )
  }
}
