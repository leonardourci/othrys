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
    expect(await page.getByRole('heading').innerText()).toBe('Connect to your Othrys')
    const details = page.locator('details')
    expect(await details.getAttribute('open')).toBe(null)
    await page.getByText(
      'More details',
      { exact: true },
    ).click()
    expect(await details.innerText()).toContain('tailscale serve status on that computer shows it.')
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
    expect(await page.locator('form').innerText()).toContain('Can\'t reach Othrys. Ask any Titan: "Why can\'t my app reach Othrys?" Your Titan checks Tailscale (/othrys-set-up-remote-access) and sends you a working link.')
    expect(await page.locator('details').getAttribute('open')).toBe(null)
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
  },
)
