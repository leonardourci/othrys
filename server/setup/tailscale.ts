import type { SetupItem } from './check.ts'
import { runFile } from '#core/run-process.ts'
import { readSettings } from '#settings/store.ts'

export type RemoteAccess = {
  tailscale: 'missing' | 'not-running' | 'no-name' | 'ready'
  name?: string
  route?: 'othrys' | 'free' | 'elsewhere' | 'funnel' | 'unknown'
  allowed?: boolean
  link?: string
}

type Handler = { Proxy?: string }
type ServeStatus = {
  TCP?: Record<string, { HTTPS?: boolean }>
  Web?: Record<string, { Handlers?: Record<string, Handler> }>
  AllowFunnel?: Record<string, boolean>
}

const TAILSCALE_TIMEOUT_MS = 5000

async function tailscaleJson<T>({ args }: { args: ['status', '--json'] | ['serve', 'status', '--json'] }): Promise<T | null> {
  try {
    const { stdout } = await runFile({
      command: 'tailscale',
      args,
      options: { timeout: TAILSCALE_TIMEOUT_MS },
      cacheMs: 0,
    })

    return JSON.parse(stdout) as T
  } catch (error) {
    const {
      code,
      killed,
    } = error as {
      code?: string | number
      killed?: boolean
    }

    if (code === 'ENOENT' || typeof code === 'number' || error instanceof SyntaxError || killed) {
      return null
    }

    throw error
  }
}

function routeFor({
  serve,
  name,
  port,
}: {
  serve: ServeStatus | null
  name: string
  port: number
}): NonNullable<RemoteAccess['route']> {
  if (!serve) {
    return 'unknown'
  }

  const host = `${name}:443`

  if (serve.AllowFunnel?.[host]) {
    return 'funnel'
  }

  const listener = serve.TCP?.['443']

  if (listener && !listener.HTTPS) {
    return 'elsewhere'
  }

  const root = serve.Web?.[host]?.Handlers?.['/']

  if (!root) {
    return 'free'
  }

  return new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${port}/?$`).test(root.Proxy ?? '') ? 'othrys' : 'elsewhere'
}

export async function remoteAccess({ port }: { port: number }): Promise<RemoteAccess> {
  const status = await tailscaleJson<{
    BackendState?: string
    Self?: { DNSName?: string }
  }>({
    args: [
      'status',
      '--json',
    ],
  })

  if (!status) {
    return { tailscale: 'missing' }
  }

  if (status.BackendState !== 'Running') {
    return { tailscale: 'not-running' }
  }

  const name = status.Self?.DNSName?.replace(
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
  const route = routeFor({
    serve,
    name,
    port,
  })
  const allowed = readSettings().settings.allowedHosts.includes(name)

  const remote: RemoteAccess = {
    tailscale: 'ready',
    name,
    route,
    allowed,
  }

  if (route === 'othrys' && allowed) {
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

  if (remote.route === 'unknown') {
    return row({
      missing: 'Othrys could not read Tailscale Serve status',
      by: 'owner',
      fix: 'check `tailscale serve status --json` before changing any routes',
    })
  }

  if (remote.route === 'funnel') {
    return row({
      missing: `Tailscale Funnel publishes ${remote.name} to the internet`,
      by: 'owner',
      fix: 'run `tailscale funnel --https=443 off`',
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
    return row({
      missing: `Tailscale Serve does not answer on ${remote.name}`,
      by: 'titan',
      fix: 'run `tailscale serve --bg <port>` with the Othrys port, and add the name to allowedHosts in settings.json',
    })
  }

  return remote.allowed ? [] : row({
    missing: `${remote.name} is not in allowedHosts, so Othrys refuses requests that use it`,
    by: 'titan',
    fix: `add ${remote.name} to allowedHosts in settings.json`,
  })
}
