// Runs for: apps/server/setup
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { infoPath } from '#app/server-state.ts'
import type { SetupItem } from '#setup/check.ts'
import { remoteAccess, remoteIssues, remoteState, type RemoteState } from '#setup/tailscale.ts'
import { operation, parsed, startOthrys, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { fakeTailscale } from '../setup/tailscale.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const NAME = 'studio.tail1234.ts.net'

const running = {
  BackendState: 'Running',
  Self: { DNSName: `${NAME}.` },
}
const serving = ({
  port,
  funnel = false,
}: {
  port: number
  funnel?: boolean
}) => ({
  TCP: { 443: { HTTPS: true } },
  Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
  AllowFunnel: { [`${NAME}:443`]: funnel },
})

const remote = async ({ titanId }: { titanId: string }) => {
  const output = parsed(await operation({
    env: process.env,
    args: [
      'setup',
      'remote',
      '--titan',
      titanId,
    ],
  }))

  return output.remote as Record<string, unknown>
}

const check = async ({ titanId }: { titanId: string }) => {
  const output = parsed(await operation({
    env: process.env,
    args: [
      'setup',
      'check',
      '--titan',
      titanId,
    ],
  }))
  const issues: SetupItem[] = output.missing ?? []

  return issues.filter(item => item.name === 'remote-access')
}

test(
  'Othrys reports one verified link once Serve reaches it and the name is allowed, and names each part that is wrong before that',
  async () => {
    const titan = await othrys.titan()
    const { port } = JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    )) as { port: number }
    editSettings({
      change: ({ document }) => {
        document.global.allowedHosts = []
      },
    })

    fakeTailscale({
      status: running,
      serve: {},
    })
    expect(await remote({ titanId: titan.id })).toMatchObject({
      route: 'free',
      name: NAME,
    })
    expect((await check({ titanId: titan.id }))[0].missing).toContain('does not answer')

    fakeTailscale({
      status: running,
      serve: serving({ port }),
    })
    expect(await remote({ titanId: titan.id })).not.toHaveProperty('link')
    expect((await check({ titanId: titan.id }))[0].missing).toContain('allowedHosts')

    editSettings({
      change: ({ document }) => {
        document.global.allowedHosts = [NAME]
      },
    })
    expect(await remote({ titanId: titan.id })).toMatchObject({
      route: 'othrys',
      funnel: false,
      allowed: true,
      link: `https://${NAME}/`,
    })
    expect(await check({ titanId: titan.id })).toEqual([])

    fakeTailscale({
      status: running,
      serve: serving({
        port,
        funnel: true,
      }),
    })
    const published = await remote({ titanId: titan.id })
    expect(published).not.toHaveProperty('link')
    expect(published).toMatchObject({
      funnel: true,
      route: 'othrys',
    })
    expect((await check({ titanId: titan.id }))[0].missing).toContain('Funnel')
  },
)

test(
  'a Serve that Othrys cannot verify never gives a link, and setup names what is wrong',
  async () => {
    const { port } = JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    )) as { port: number }
    editSettings({
      change: ({ document }) => {
        document.global.allowedHosts = [NAME]
      },
    })

    const issue = async () => {
      const [first] = remoteIssues(await remoteState({ port }))

      if (!first) {
        throw new Error('Expected setup to name a remote-access issue')
      }

      return first
    }

    fakeTailscale({
      status: running,
      serve: { TCP: { 443: { HTTPS: true } } },
    })
    expect((await issue()).fix).toContain('othrys setup remote --fix')

    const configured = serving({ port })

    for (const serve of [
      {
        ...configured,
        AllowFunnel: { [`${NAME}:443`]: 0 },
      },
      {
        ...configured,
        Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: [`http://127.0.0.1:${port}`] } } } },
      },
      {
        ...configured,
        Web: { [`${NAME}:443`]: { Handlers: [] } },
      },
    ]) {
      fakeTailscale({
        status: running,
        serve,
      })
      const malformed = await remoteAccess({ port })
      expect(malformed.route).toBe('unknown')

      if (serve.AllowFunnel[`${NAME}:443`] === 0) {
        expect(malformed.funnel).toBeUndefined()
      }

      expect(malformed).not.toHaveProperty('link')
    }

    fakeTailscale({
      status: running,
      serve: { Web: serving({ port }).Web },
    })
    const withoutListener = await remoteAccess({ port })
    expect(withoutListener).not.toHaveProperty('link')
    expect(withoutListener.route).toBe('unknown')

    fakeTailscale({
      status: running,
      serve: {
        AllowFunnel: { [`${NAME}:443`]: true },
        Web: configured.Web,
      },
    })
    expect((await issue()).missing).toContain('Funnel')

    fakeTailscale({
      status: running,
      serve: serving({ port: port + 1 }),
    })
    expect(await remoteAccess({ port })).not.toHaveProperty('link')
    expect((await issue()).missing).toContain('something other than Othrys')

    fakeTailscale({
      status: running,
      serve: { TCP: { 443: { TCPForward: '127.0.0.1:8080' } } },
    })
    expect(await remoteAccess({ port })).toMatchObject({ route: 'elsewhere' })

    fakeTailscale({
      status: running,
      serve: undefined,
    })
    const unreadable = await remoteAccess({ port })
    expect(unreadable.route).toBe('unknown')
    expect(unreadable.funnel).toBeUndefined()
    expect(unreadable).not.toHaveProperty('link')
    expect((await issue()).missing).toContain('Serve status')

    fakeTailscale({
      status: { BackendState: 'Running' },
      serve: {},
    })
    expect(await remoteAccess({ port })).toEqual({ tailscale: 'no-name' })
    expect((await issue()).missing).toContain('MagicDNS')

    fakeTailscale({
      status: { BackendState: 'NeedsLogin' },
      serve: {},
    })
    expect((await issue()).missing).toContain('signed out')

    fakeTailscale({
      status: undefined,
      serve: {},
    })
    expect(await remoteAccess({ port })).toEqual({ tailscale: 'unknown' })
    expect((await issue()).missing).toContain('Tailscale status')

    fakeTailscale({
      status: running,
      statusExit: 1,
      serve: {},
    })
    expect(await remoteAccess({ port })).toEqual({ tailscale: 'unknown' })
    expect((await issue()).missing).toContain('Tailscale status')
  },
)

test(
  'a computer without Tailscale gets no remote-access row',
  async () => {
    const titan = await othrys.titan()
    vi.stubEnv(
      'PATH',
      mkdtempSync(join(
        tmpdir(),
        'empty-',
      )),
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    expect(await remote({ titanId: titan.id })).toEqual({ tailscale: 'missing' })
    expect(await check({ titanId: titan.id })).toEqual([])
  },
)

const runningPort = () => (JSON.parse(readFileSync(
  infoPath(),
  'utf8',
)) as { port: number }).port

const allowHosts = ({ names }: { names: string[] }) => editSettings({
  change: ({ document }) => {
    document.global.allowedHosts = names
  },
})

const fixRemote = async ({ titanId }: { titanId: string }) => parsed(await operation({
  env: process.env,
  args: [
    'setup',
    'remote',
    '--fix',
    '--titan',
    titanId,
  ],
})) as RemoteState

test(
  'the fix serves Othrys, allows the name beside the others and gives the link, and leaves a working setup alone',
  async () => {
    const titan = await othrys.titan()
    const port = runningPort()
    allowHosts({ names: ['proxy.example.com'] })
    const { serveRuns } = fakeTailscale({
      status: running,
      serve: {},
      serveBg: {
        answer: 'started',
        then: serving({ port }),
      },
    })

    const fixed = await fixRemote({ titanId: titan.id })
    expect(fixed.remote.link).toBe(`https://${NAME}/`)
    expect(fixed.problem).toBeUndefined()
    expect(savedSettings().global.allowedHosts).toEqual([
      'proxy.example.com',
      NAME,
    ])
    expect(serveRuns()).toEqual([`serve --bg ${port}`])

    expect((await fixRemote({ titanId: titan.id })).remote.link).toBe(`https://${NAME}/`)
    expect(serveRuns()).toHaveLength(1)
  },
)

test(
  'the fix changes nothing when Funnel is on, another program has the address or Tailscale is signed out, and says what only the owner can do',
  async () => {
    const titan = await othrys.titan()
    const port = runningPort()
    allowHosts({ names: [] })

    for (const {
      status = running,
      serve,
      missing,
    } of [
        {
          serve: serving({
            port,
            funnel: true,
          }),
          missing: 'Funnel',
        },
        {
          serve: serving({ port: port + 1 }),
          missing: 'something other than Othrys',
        },
        {
          status: { BackendState: 'NeedsLogin' },
          serve: {},
          missing: 'signed out',
        },
      ]) {
      fakeTailscale({
        status,
        serve,
      })
      const { problem } = await fixRemote({ titanId: titan.id })
      expect(problem?.by).toBe('owner')
      expect(problem?.missing).toContain(missing)
    }

    fakeTailscale({
      status: running,
      serve: {},
      serveBg: { answer: 'off' },
    })
    expect((await fixRemote({ titanId: titan.id })).problem?.page).toBe('https://login.tailscale.com/f/serve?node=nTEST')

    fakeTailscale({
      status: running,
      serve: {},
      serveBg: { answer: 'refused' },
    })
    expect((await fixRemote({ titanId: titan.id })).problem?.missing).toContain('Access denied')
    expect(savedSettings().global.allowedHosts).toEqual([])
  },
)
