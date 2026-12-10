import type {} from '../../ui/src/shell/native-surface-state.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { preview, type PreviewServer } from 'vite'
import { buildShellUi } from '../../scripts/shells/build-ui.ts'
import { openTitan } from './page.ts'

let server: PreviewServer
let port: number

beforeAll(async () => {
  await buildShellUi()
  server = await preview({
    configFile: 'ui/shell.vite.config.ts',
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
  'first launch asks for an empty server address and submits the selected address to the host',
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
    expect(await address.inputValue()).toBe('')
    expect(await address.getAttribute('placeholder')).toBe('https://<computer>.<tailnet>.ts.net')
    const guidance = page.getByText(/tailscale serve status on that computer shows it/)
    expect(await guidance.isVisible()).toBe(false)
    await page.getByText(
      'More details',
      { exact: true },
    ).click()
    expect(await guidance.isVisible()).toBe(true)
    await address.fill('https://example.com/titan/example/')
    const session = await page.context().newCDPSession(page)
    await session.send('Page.enable')
    const navigation = new Promise<string>(resolve => session.once(
      'Page.frameRequestedNavigation',
      ({ url }) => resolve(url),
    ))
    await page.getByRole(
      'button',
      {
        name: 'Connect',
        exact: true,
      },
    ).click()
    const requested = new URL(await navigation)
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

test(
  'Desktop recovery offers a local retry without asking for a server address',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/?local=1&offline=1`)
    expect(await page.getByRole(
      'textbox',
      { name: 'Server address' },
    ).count()).toBe(0)
    expect(await page.getByRole(
      'heading',
      { name: 'Othrys is offline' },
    ).isVisible()).toBe(true)
    const session = await page.context().newCDPSession(page)
    await session.send('Page.enable')
    const navigation = new Promise<string>(resolve => session.once(
      'Page.frameRequestedNavigation',
      ({ url }) => resolve(url),
    ))
    await page.getByRole(
      'button',
      { name: 'Try again' },
    ).click()
    expect(await navigation).toBe('othrys://retry')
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
    const session = await page.context().newCDPSession(page)
    await session.send('Page.enable')
    const navigation = new Promise<string>(resolve => session.once(
      'Page.frameRequestedNavigation',
      ({ url }) => resolve(url),
    ))
    await dialog.getByRole(
      'button',
      {
        name: 'Update',
        exact: true,
      },
    ).click()
    const requested = new URL(await navigation)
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
    await address.fill('https://example.com/')
    expect(await address.inputValue()).toBe('https://example.com/')
    const session = await page.context().newCDPSession(page)
    await session.send('Page.enable')
    const navigation = new Promise<string>(resolve => session.once(
      'Page.frameRequestedNavigation',
      ({ url }) => resolve(url),
    ))
    await notice.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    const requested = new URL(await navigation)
    expect(requested.searchParams.get('token')).toBe('test-notice-token')
    expect(requested.searchParams.get('action')).toBe('dismiss')
    await notice.waitFor({ state: 'hidden' })
    expect(await page.evaluate(() => window.othrysNativeSurface)).toBe(null)
  },
)

test(
  'desktop retry failures appear inside the recovery page',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/?local=1&offline=1&error=Could%20not%20start%20the%20server`)
    expect(await page.getByRole('alert').innerText()).toBe('Could not start the server')
    expect(await page.getByRole(
      'button',
      { name: 'Try again' },
    ).isVisible()).toBe(true)
  },
)

test(
  'connection validation uses inline Othrys feedback',
  async () => {
    const page = await openTitan({
      port,
      titanId: 'unused',
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${port}/`)
    const connect = page.getByRole(
      'button',
      {
        name: 'Connect',
        exact: true,
      },
    )
    const address = page.getByRole(
      'textbox',
      { name: 'Server address' },
    )
    await connect.click()
    expect(await page.getByRole('alert').innerText()).toBe('Server address is required.')
    await address.fill('not a URL')
    expect(await page.getByRole('alert').count()).toBe(0)
    await connect.click()
    expect(await page.getByRole('alert').innerText()).toBe('Enter a valid server address.')
  },
)
