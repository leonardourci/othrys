import { runFile } from '#core/run-process.ts'
import { readSettings } from '#settings/store.ts'

export type RemoteAccess = {
  tailscale: 'missing' | 'not-running' | 'no-name' | 'ready'
  name?: string
  // How port 443 of the name reaches Othrys; funnel means it is public.
  route?: 'othrys' | 'free' | 'elsewhere' | 'funnel'
  allowed?: boolean
  // The address to open from the owner's other devices, set only once every part works.
  link?: string
}

type Handler = { Proxy?: string }
type ServeStatus = {
  Web?: Record<string, { Handlers?: Record<string, Handler> }>
  AllowFunnel?: Record<string, boolean>
}

const TAILSCALE_TIMEOUT_MS = 5000

// Read-only: only `status` and `serve status` run; Othrys never changes Tailscale.
async function tailscaleJson<T>({ args }: { args: string[] }): Promise<T | null> {
  try {
    const { stdout } = await runFile({
      command: 'tailscale',
      args,
      options: { timeout: TAILSCALE_TIMEOUT_MS },
      cacheMs: 0,
    })

    return JSON.parse(stdout) as T
  } catch (error) {
    const code = (error as { code?: string | number }).code

    // A missing binary, a failing command (daemon down) and unreadable output all mean "no Tailscale answer".
    if (code === 'ENOENT' || typeof code === 'number' || error instanceof SyntaxError || (error as { killed?: boolean }).killed) {
      return null
    }

    throw error
  }
}

export function routeFor({
  serve,
  name,
  port,
}: {
  serve: ServeStatus
  name: string
  port: number
}): NonNullable<RemoteAccess['route']> {
  const host = `${name}:443`

  if (serve.AllowFunnel?.[host]) {
    return 'funnel'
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
    serve: serve ?? {},
    name,
    port,
  })
  const allowed = readSettings().settings.allowedHosts.includes(name)

  return {
    tailscale: 'ready',
    name,
    route,
    allowed,
    ...route === 'othrys' && allowed ? { link: `https://${name}/` } : {},
  }
}

export function remoteIssues({ remote }: { remote: RemoteAccess }) {
  const row = ({
    missing,
    by,
    fix,
  }: {
    missing: string
    by: 'titan' | 'owner'
    fix: string
  }) => [
    {
      name: 'remote-access',
      missing,
      by,
      fix,
    },
  ]

  // Tailscale is optional: a computer without it has no remote access to report.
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
