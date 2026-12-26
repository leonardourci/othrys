// Runs for: apps/desktop, apps/mobile, apps/web/src/shell, scripts/desktop
import type {} from '#web-shell/native-surface-state.ts'
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { join, relative, sep } from 'node:path'
import { preview, type PreviewServer } from 'vite'
import { buildShellUi } from '../../scripts/desktop/build-ui.ts'
import { START_PAGE } from '#desktop/profile.ts'
import { openTitan } from '../setup/browser/page.ts'

let server: PreviewServer
let port: number
let shellModules: string[]

async function hostRequest({
  page,
  act,
}: {
  page: Page
  act(): Promise<void>
}) {
  const session = await page.context().newCDPSession(page)
  await session.send('Page.enable')
  const navigation = new Promise<string>(resolve => session.once(
    'Page.frameRequestedNavigation',
    ({ url }) => resolve(url),
  ))
  await act()

  return new URL(await navigation)
}

beforeAll(async () => {
  const built = await buildShellUi()
  shellModules = [built].flat()
    .flatMap(result => 'output' in result ? result.output : [])
    .flatMap(file => file.type === 'chunk' ? file.moduleIds : [])
  server = await preview({
    configFile: 'apps/web/shell.vite.config.ts',
    configLoader: 'native',
    preview: {
      host: '127.0.0.1',
      port: 0,
    },
  })
  port = (server.httpServer.address() as { port: number }).port
})

afterAll(async () => {
  await server?.close()
})

test(
  'the shell page builds from source files and never from dist, which an upgrade has not built yet',
  () => {
    expect(shellModules.length).toBeGreaterThan(0)
    expect(shellModules.filter(id => relative(
      process.cwd(),
      id,
    ).startsWith(`dist${sep}`))).toEqual([])
  },
)

test(
  'the page the desktop app opens at start is in what its build copies',
  () => {
    expect(existsSync(join(
      'apps/.build',
      START_PAGE,
    ))).toBe(true)
  },
)

test(
  'first launch asks for an empty server address, explains invalid ones inline and submits the selected address to the host',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/`)
    const address = page.getByRole(
      'textbox',
      { name: 'Server address' },
    )
    const connect = page.getByRole(
      'button',
      {
        name: 'Connect',
        exact: true,
      },
    )
    expect(await address.inputValue()).toBe('')
    await connect.click()
    expect(await page.getByRole('alert').innerText()).toBe('Server address is required.')
    await address.fill('not a URL')
    expect(await page.getByRole('alert').count()).toBe(0)
    await connect.click()
    expect(await page.getByRole('alert').innerText()).toBe('Enter a valid server address.')
    expect(await address.getAttribute('placeholder')).toBe('https://<computer>.<tailnet>.ts.net')
    const guidance = page.getByText(/tailscale serve status on that computer shows it/)
    expect(await guidance.isVisible()).toBe(false)
    await page.getByText(
      'More details',
      { exact: true },
    ).click()
    expect(await guidance.isVisible()).toBe(true)
    await address.fill('https://example.com/titan/example/')
    const requested = await hostRequest({
      page,
      act: () => connect.click(),
    })
    expect(requested.protocol).toBe('othrys:')
    expect(requested.host).toBe('connect')
    expect(requested.searchParams.get('server')).toBe('https://example.com/titan/example/')
  },
)

test(
  'offline retry retains the saved address and rejects embedded credentials',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/?offline=1&server=https%3A%2F%2Fexample.com%2F`)
    expect(await page.getByText(/^Can't reach Othrys\./).isVisible()).toBe(true)
    expect(await page.getByText(/^Check that Tailscale is connected/).isVisible()).toBe(false)
    const address = page.getByRole(
      'textbox',
      { name: 'Server address' },
    )
    expect(await address.inputValue()).toBe('https://example.com/')
    await address.fill('https://user:secret@example.com')
    await page.getByRole(
      'button',
      {
        name: 'Connect',
        exact: true,
      },
    ).click()
    expect(await page.getByRole('alert').innerText()).toContain('without a username or password')
    expect(new URL(page.url()).searchParams.has('offline')).toBe(true)
    await address.fill('https://example.com/')
    expect(await page.getByRole('alert').count()).toBe(0)
  },
)

test.each([
  {
    problem: 'name',
    says: 'This device does not know studio.example.ts.net. Open Tailscale on this device and connect it.',
  },
  {
    problem: 'silent',
    says: 'studio.example.ts.net does not answer. That computer may be asleep or switched off, or Tailscale is not connected there.',
  },
  {
    problem: 'stopped',
    says: 'studio.example.ts.net answers, but Othrys is not running there. Start Othrys on that computer.',
  },
  {
    problem: 'refused',
    says: 'Othrys does not allow the name studio.example.ts.net. Open Settings › Access in Othrys on that computer.',
  },
  {
    problem: 'certificate',
    says: 'studio.example.ts.net has no valid certificate. Check the address.',
  },
  {
    problem: 'silent',
    server: 'http://192.168.1.20:4747/',
    says: '192.168.1.20 does not answer. That computer may be asleep or switched off.',
  },
  {
    problem: 'name',
    offline: true,
    says: 'This device has no connection. Check Wi-Fi or mobile data, then try again.',
  },
])(
  'a failed connection says what is wrong instead of a list of guesses ($problem, device offline: $offline)',
  async ({
    problem,
    server = 'https://studio.example.ts.net/',
    offline = false,
    says,
  }) => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    onTestFinished(() => page.close())

    if (offline) {
      await page.addInitScript(() => Object.defineProperty(
        navigator,
        'onLine',
        { get: () => false },
      ))
    }

    const parameters = new URLSearchParams({
      offline: '1',
      problem,
      server,
    })
    await page.goto(`http://127.0.0.1:${port}/?${parameters}`)
    await page.getByText(
      says,
      { exact: true },
    ).waitFor()
    expect(await page.getByText('More details').count()).toBe(0)
    expect(await page.getByRole(
      'textbox',
      { name: 'Server address' },
    ).inputValue()).toBe(server)
  },
)

test(
  'a failure of another kind keeps the general advice, which names Settings › Access',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    onTestFinished(() => page.close())
    await page.goto(`http://127.0.0.1:${port}/?offline=1&problem=other&server=https%3A%2F%2Fstudio.example.ts.net%2F`)
    await page.getByText(/^Can't reach Othrys\. Open Settings › Access in Othrys on your computer/).waitFor()
    expect(await page.getByText('More details').count()).toBe(1)
  },
)

test(
  'Desktop recovery shows the start failure and offers a local retry without asking for a server address',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/?local=1&offline=1&error=Could%20not%20start%20the%20server`)
    expect(await page.getByRole('alert').innerText()).toBe('Could not start the server')
    expect(await page.getByRole(
      'textbox',
      { name: 'Server address' },
    ).count()).toBe(0)
    expect(await page.getByRole(
      'heading',
      { name: 'Othrys is offline' },
    ).isVisible()).toBe(true)
    const requested = await hostRequest({
      page,
      act: () => page.getByRole(
        'button',
        { name: 'Try again' },
      ).click(),
    })
    expect(requested.href).toBe('othrys://retry')
  },
)

test(
  'Android update offer uses Othrys controls and returns its token to the host',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/`)
    await page.evaluate(() => {
      window.othrysNativeSurface = {
        title: 'Update Othrys',
        message: 'A new Android app is available (1.2.3). Your connection and login will be kept.',
        token: 'test-update-token',
        action: 'download',
        label: 'Update',
        dismissLabel: 'Later',
      }
      window.dispatchEvent(new Event('othrys-native-surface'))
    })
    const dialog = page.getByRole(
      'dialog',
      { name: 'Update Othrys' },
    )
    await dialog.waitFor()
    expect(await dialog.getByRole('status').innerText()).toContain('1.2.3')
    expect(await dialog.getByRole(
      'button',
      {
        name: 'Later',
        exact: true,
      },
    ).isVisible()).toBe(true)
    const requested = await hostRequest({
      page,
      act: () => dialog.getByRole(
        'button',
        {
          name: 'Update',
          exact: true,
        },
      ).click(),
    })
    expect(requested.protocol).toBe('othrys:')
    expect(requested.host).toBe('surface')
    expect(requested.searchParams.get('token')).toBe('test-update-token')
    expect(requested.searchParams.get('action')).toBe('download')
    await dialog.waitFor({ state: 'hidden' })
  },
)

test(
  'host feedback survives UI mounting and its notice dismisses through the host',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.addInitScript(() => {
      window.othrysNativeSurface = {
        title: 'Othrys',
        message: 'Could not paste the image.',
        token: 'test-notice-token',
      }
    })
    await page.goto(`http://127.0.0.1:${port}/`)
    const notice = page.getByRole(
      'status',
      {
        name: 'Othrys',
        exact: true,
      },
    )
    await notice.waitFor()
    expect(await notice.innerText()).toBe('Could not paste the image.')
    expect(await page.getByRole('dialog').count()).toBe(0)
    const address = page.getByRole(
      'textbox',
      { name: 'Server address' },
    )
    await address.click()
    await page.keyboard.type('https://example.com/')
    expect(await address.inputValue()).toBe('https://example.com/')
    const requested = await hostRequest({
      page,
      act: () => notice.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click(),
    })
    expect(requested.searchParams.get('token')).toBe('test-notice-token')
    expect(requested.searchParams.get('action')).toBe('dismiss')
    await notice.waitFor({ state: 'hidden' })
    expect(await page.evaluate(() => window.othrysNativeSurface)).toBe(null)
  },
)
