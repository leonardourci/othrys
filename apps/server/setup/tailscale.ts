import type { SetupItem } from './check.ts'
import { runFile } from '#core/run-process.ts'
import { readSettings } from '#settings/store.ts'

export type RemoteAccess = {
  tailscale: 'missing' | 'unknown' | 'not-running' | 'no-name' | 'ready'
  name?: string
  route?: 'othrys' | 'free' | 'elsewhere' | 'unknown'
  funnel?: boolean
  allowed?: boolean
  link?: string
}

type Handler = { Proxy?: string }
type ServeStatus = {
  TCP?: Record<string, { HTTPS?: boolean }>
  Web?: Record<string, { Handlers?: Record<string, Handler> }>
  AllowFunnel?: Record<string, boolean>
}

interface TailnetMachine {
  DNSName?: string
  UserID?: number
  OS?: string
  Online?: boolean
}

interface Tailnet {
  BackendState?: string
  Self?: TailnetMachine
  Peer?: Record<string, TailnetMachine>
}

export type TailnetStatus = { state: 'missing' | 'unknown' | 'not-running' } | {
  state: 'running'
  status: Tailnet
}

const TAILSCALE_TIMEOUT_MS = 5000

function isObject({ value }: { value: unknown }) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function tailscaleJson<T>({ args }: { args: ['status', '--json'] | ['serve', 'status', '--json'] }): Promise<T | null | undefined> {
  try {
    const { stdout } = await runFile({
      command: 'tailscale',
      args,
      options: { timeout: TAILSCALE_TIMEOUT_MS },
      cacheMs: 0,
    })

    const result: unknown = JSON.parse(stdout)

    if (!isObject({ value: result })) {
      return null
    }

    return result as T
  } catch (error) {
    const {
      code,
      killed,
    } = error as {
      code?: string | number
      killed?: boolean
    }

    if (code === 'ENOENT') {
      return undefined
    }

    if (code === 'EACCES' || typeof code === 'number' || error instanceof SyntaxError || killed) {
      return null
    }

    throw error
  }
}

function funnelFor({
  serve,
  host,
}: {
  serve: ServeStatus | null | undefined
  host: string
}) {
  if (!serve || (serve.AllowFunnel !== undefined && !isObject({ value: serve.AllowFunnel }))) {
    return undefined
  }

  const funnel = serve.AllowFunnel?.[host]

  if (funnel === undefined) {
    return false
  }

  return typeof funnel === 'boolean' ? funnel : undefined
}

function routeFor({
  serve,
  host,
  port,
}: {
  serve: ServeStatus
  host: string
  port: number
}): NonNullable<RemoteAccess['route']> {
  const listener = serve.TCP?.['443']
  const site = serve.Web?.[host]
  const root = site?.Handlers?.['/']
  const sections = [
    serve.TCP,
    listener,
    serve.Web,
    site,
    site?.Handlers,
    root,
  ]

  if (sections.some(value => value !== undefined && !isObject({ value }))) {
    return 'unknown'
  }

  if (listener && listener.HTTPS !== true) {
    return 'elsewhere'
  }

  if (!root) {
    return 'free'
  }

  if (!listener || (root.Proxy !== undefined && typeof root.Proxy !== 'string')) {
    return 'unknown'
  }

  return new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${port}/?$`).test(root.Proxy ?? '') ? 'othrys' : 'elsewhere'
}

export async function tailnetStatus(): Promise<TailnetStatus> {
  const status = await tailscaleJson<Tailnet>({
    args: [
      'status',
      '--json',
    ],
  })

  if (status === undefined) {
    return { state: 'missing' }
  }

  if (!status || typeof status.BackendState !== 'string') {
    return { state: 'unknown' }
  }

  return status.BackendState === 'Running' ? {
    state: 'running',
    status,
  } : { state: 'not-running' }
}

export async function remoteAccess({ port }: { port: number }): Promise<RemoteAccess> {
  const tailnet = await tailnetStatus()

  if (tailnet.state !== 'running') {
    return { tailscale: tailnet.state }
  }

  const { status } = tailnet
  const dnsName = status.Self?.DNSName

  if (dnsName !== undefined && typeof dnsName !== 'string') {
    return { tailscale: 'unknown' }
  }

  const name = dnsName?.replace(
    /\.$/,
    '',
  )

  if (!name) {
    return { tailscale: 'no-name' }
  }

  const serve = await tailscaleJson<ServeStatus>({
    args: [
      'serve',
      'status',
      '--json',
    ],
  })
  const host = `${name}:443`
  const funnel = funnelFor({
    serve,
    host,
  })
  const route = serve && funnel !== undefined ? routeFor({
    serve,
    host,
    port,
  }) : 'unknown'
  const allowed = readSettings().settings.allowedHosts.includes(name)

  const remote: RemoteAccess = {
    tailscale: 'ready',
    name,
    route,
    funnel,
    allowed,
  }

  if (route === 'othrys' && allowed && funnel === false) {
    remote.link = `https://${name}/`
  }

  return remote
}

export function remoteIssues({ remote }: { remote: RemoteAccess }) {
  const row = ({
    missing,
    by,
    fix,
  }: Omit<SetupItem, 'name'>): SetupItem[] => [
    {
      name: 'remote-access',
      missing,
      by,
      fix,
    },
  ]

  if (remote.tailscale === 'missing') {
    return []
  }

  if (remote.tailscale === 'unknown') {
    return row({
      missing: 'Othrys could not read Tailscale status',
      by: 'owner',
      fix: 'check `tailscale status --json` before changing any routes',
    })
  }

  if (remote.tailscale === 'not-running') {
    return row({
      missing: 'Tailscale is signed out or stopped, so other devices cannot reach Othrys',
      by: 'owner',
      fix: 'sign in to Tailscale on this computer',
    })
  }

  if (remote.tailscale === 'no-name') {
    return row({
      missing: 'Tailscale has no MagicDNS name for this computer',
      by: 'owner',
      fix: 'turn on MagicDNS and HTTPS Certificates in the Tailscale admin console (https://login.tailscale.com/admin/dns)',
    })
  }

  if (remote.funnel) {
    return row({
      missing: `Tailscale Funnel publishes ${remote.name} to the internet`,
      by: 'owner',
      fix: 'run `tailscale funnel --https=443 off`',
    })
  }

  if (remote.route === 'unknown') {
    return row({
      missing: 'Othrys could not read Tailscale Serve status',
      by: 'owner',
      fix: 'check `tailscale serve status --json` before changing any routes',
    })
  }

  if (remote.route === 'elsewhere') {
    return row({
      missing: `${remote.name} serves something other than Othrys at its root`,
      by: 'owner',
      fix: 'move that route, then run `tailscale serve --bg <port>` with the Othrys port',
    })
  }

  if (remote.route === 'free') {
    const serve = 'run `tailscale serve --bg <port>` with the Othrys port'

    return row({
      missing: `Tailscale Serve does not answer at the root of ${remote.name}`,
      by: 'titan',
      fix: remote.allowed ? serve : `${serve}, and add the name to allowedHosts in settings.json`,
    })
  }

  return remote.allowed ? [] : row({
    missing: `${remote.name} is not in allowedHosts, so Othrys refuses requests that use it`,
    by: 'titan',
    fix: `add ${remote.name} to allowedHosts in settings.json`,
  })
}
