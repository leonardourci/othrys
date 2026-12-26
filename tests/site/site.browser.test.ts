// Runs for: apps/site
// Holds: at the smallest phone, a tablet and a computer nothing runs sideways, the star count arrives without moving the page, Copy puts the install commands on the clipboard or marks them when the browser refuses, and the film plays both screens, stops with its button and never starts by itself for people who asked for less motion.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core'
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest'
import { INSTALL } from '#site/page.ts'

const ORIGIN = 'https://othrys.test'
const BUILD_LIMIT_MS = 30_000
const COMPUTER = {
  width: 1440,
  height: 900,
}

let site: string
let browser: Browser

beforeAll(async () => {
  site = mkdtempSync(join(
    tmpdir(),
    'site-',
  ))
  execFileSync(
    process.execPath,
    [
      join(
        import.meta.dirname,
        '../../apps/site/build.ts',
      ),
      site,
    ],
    {
      stdio: 'pipe',
      timeout: BUILD_LIMIT_MS,
    },
  )
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
  })
})

afterAll(() => browser.close())

// The build's own headers go along, since a wrong script hash there would switch the page's script off.
const securityPolicy = () => /Content-Security-Policy: (.+)/.exec(readFileSync(
  join(
    site,
    '_headers',
  ),
  'utf8',
))![1]!

async function openSite({
  stars = 4,
  holdStars,
  ...options
}: BrowserContextOptions & {
  stars?: number | null
  holdStars?: Promise<void>
}) {
  const context = await browser.newContext({
    viewport: COMPUTER,
    ...options,
  })
  onTestFinished(() => context.close())
  const page = await context.newPage()
  await page.route(
    `${ORIGIN}/**`,
    async route => {
      const { pathname } = new URL(route.request().url())

      if (pathname === '/stars') {
        await holdStars

        return route.fulfill({ json: { stars } })
      }

      const path = join(
        site,
        pathname,
      )
      const file = existsSync(path) && statSync(path).isDirectory() ? join(
        path,
        'index.html',
      ) : path

      return route.fulfill({
        path: file,
        headers: file.endsWith('.html') ? {
          'content-type': 'text/html',
          'content-security-policy': securityPolicy(),
        } : undefined,
      })
    },
  )
  await page.goto(ORIGIN)

  return page
}

test.for([
  {
    width: 360,
    height: 740,
  },
  {
    width: 820,
    height: 1180,
  },
  COMPUTER,
])(
  'at $width pixels nothing runs sideways and the star count moves nothing',
  async ({
    width,
    height,
  }) => {
    const viewport = {
      width,
      height,
    }
    const {
      promise: held,
      resolve: letGo,
    } = Promise.withResolvers<void>()
    const page = await openSite({
      viewport,
      holdStars: held,
    })
    const button = page.locator('.top .star')
    const before = await button.boundingBox()

    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)

    letGo()
    await button.getByText(
      '4',
      { exact: true },
    ).waitFor()

    expect(await button.boundingBox()).toEqual(before)
    expect(await button.innerText()).toContain('4')
  },
)

test(
  'Copy puts the install commands on the clipboard and says so',
  async () => {
    const page = await openSite({
      permissions: [
        'clipboard-read',
        'clipboard-write',
      ],
    })
    await page.getByRole(
      'button',
      { name: 'Copy' },
    ).click()
    await page.getByRole(
      'button',
      { name: 'Copied' },
    ).waitFor()

    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL)
  },
)

test(
  'when the browser refuses the clipboard, Copy marks the commands instead',
  async () => {
    const page = await openSite({})
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new DOMException(
        'Write permission denied.',
        'NotAllowedError',
      ))
    })
    await page.getByRole(
      'button',
      { name: 'Copy' },
    ).click()

    await expect.poll(() => page.evaluate(() => getSelection()!.toString().trim())).toBe(INSTALL)
    expect(await page.getByRole(
      'button',
      { name: 'Copied' },
    ).count()).toBe(0)
  },
)

test(
  'both screens of the film play until the button stops them',
  async () => {
    const page = await openSite({})
    const paused = () => page.evaluate(() => [...document.querySelectorAll('video')].map(film => film.paused))
    await expect.poll(paused).toEqual([
      false,
      false,
    ])
    await page.getByRole(
      'button',
      { name: 'Pause the film' },
    ).click()
    await expect.poll(paused).toEqual([
      true,
      true,
    ])
    await page.getByRole(
      'button',
      { name: 'Play the film' },
    ).click()
    await expect.poll(paused).toEqual([
      false,
      false,
    ])
  },
)

test(
  'the film waits for a press when less motion is asked for',
  async () => {
    const page = await openSite({ reducedMotion: 'reduce' })
    await page.getByRole(
      'button',
      { name: 'Play the film' },
    ).waitFor()

    const sources = await page.evaluate(() => [...document.querySelectorAll('video')].map(film => film.getAttribute('src')))
    expect(sources).toEqual([
      null,
      null,
    ])
  },
)
