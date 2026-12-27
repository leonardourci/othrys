import type { SetupItem } from './check.ts'
import { runFile, runProcess } from '#app/run-process.ts'
import type { Meta } from '#cli/command-meta.ts'
import { readSettings, saveSettings } from '#settings/store.ts'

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

interface RemoteProblem extends Omit<SetupItem, 'name'> {
  title: string
  page?: string
}

export type RemoteState = {
  remote: RemoteAccess
  problem?: RemoteProblem
}

const TAILSCALE_TIMEOUT_MS = 5000
const SERVE_TIMEOUT_MS = 20_000
const FIX_COMMAND = 'run `othrys setup remote --fix`'
const DNS_PAGE = 'https://login.tailscale.com/admin/dns'
const DOWNLOAD_PAGE = 'https://tailscale.com/download'
const TAILSCALE_PAGE = /https:\/\/login\.tailscale\.com\/\S+/
const REASON_LENGTH = 300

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

function serveProblem({ remote }: { remote: RemoteAccess }): RemoteProblem | undefined {
  if (remote.funnel) {
    return {
      title: 'Open to the whole internet',
      missing: `Tailscale Funnel publishes ${remote.name} to the internet`,
      by: 'owner',
      fix: 'run `tailscale funnel --https=443 off`',
    }
  }

  if (remote.route === 'unknown') {
    return {
      title: 'Tailscale Serve did not answer',
      missing: 'Othrys could not read Tailscale Serve status',
      by: 'owner',
      fix: 'check `tailscale serve status --json` before changing any routes',
    }
  }

  if (remote.route === 'elsewhere') {
    return {
      title: 'Another program uses this address',
      missing: `${remote.name} serves something other than Othrys at its root`,
      by: 'owner',
      fix: `move that route, then ${FIX_COMMAND}`,
    }
  }

  if (remote.route === 'free') {
    return {
      title: 'Not set up',
      missing: `Tailscale Serve does not answer at the root of ${remote.name}`,
      by: 'titan',
      fix: FIX_COMMAND,
    }
  }

  return remote.allowed ? undefined : {
    title: 'Not set up',
    missing: `${remote.name} is not in allowedHosts, so Othrys refuses requests that use it`,
    by: 'titan',
    fix: FIX_COMMAND,
  }
}

function remoteProblem({ remote }: { remote: RemoteAccess }): RemoteProblem | undefined {
  switch (remote.tailscale) {
    case 'missing':
      return {
        title: 'Tailscale is not installed',
        missing: 'Tailscale is not installed on this computer',
        by: 'owner',
        fix: `install Tailscale (${DOWNLOAD_PAGE}) and sign in`,
        page: DOWNLOAD_PAGE,
      }
    case 'unknown':
      return {
        title: 'Tailscale did not answer',
        missing: 'Othrys could not read Tailscale status',
        by: 'owner',
        fix: 'check `tailscale status --json` before changing any routes',
      }
    case 'not-running':
      return {
        title: 'Tailscale is signed out',
        missing: 'Tailscale is signed out or stopped, so other devices cannot reach Othrys',
        by: 'owner',
        fix: 'sign in to Tailscale on this computer',
      }
    case 'no-name':
      return {
        title: 'This computer has no Tailscale name',
        missing: 'Tailscale has no MagicDNS name for this computer',
        by: 'owner',
        fix: `turn on MagicDNS and HTTPS Certificates in the Tailscale admin console (${DNS_PAGE})`,
        page: DNS_PAGE,
      }
    case 'ready':
      return serveProblem({ remote })
  }
}

export async function remoteState({ port }: { port: number }): Promise<RemoteState> {
  const remote = await remoteAccess({ port })

  return {
    remote,
    problem: remoteProblem({ remote }),
  }
}

async function serveOthrys({ port }: { port: number }): Promise<RemoteProblem | undefined> {
  const {
    status,
    stdout,
    stderr,
  } = await runProcess({
    command: 'tailscale',
    args: [
      'serve',
      '--bg',
      String(port),
    ],
    timeout: SERVE_TIMEOUT_MS,
    cacheMs: 0,
  })
  const page = TAILSCALE_PAGE.exec(stdout)?.[0]

  if (page) {
    return {
      title: 'Tailscale Serve is off in your tailnet',
      missing: 'Tailscale Serve is off in your tailnet, so nothing answers at the address',
      by: 'owner',
      fix: `turn it on at ${page}, then ${FIX_COMMAND}`,
      page,
    }
  }

  if (status === 0) {
    return undefined
  }

  const reason = stderr.replace(
    /\s+/g,
    ' ',
  ).trim()
    .slice(
      0,
      REASON_LENGTH,
    )

  return {
    title: 'Tailscale refused',
    missing: `Tailscale refused to serve Othrys: ${reason || 'it gave no reason'}`,
    by: 'owner',
    fix: `run \`tailscale serve --bg ${port}\` in a terminal to see why`,
  }
}

export async function fixRemote({
  port,
  titanId,
  meta,
}: {
  port: number
  titanId: string
  meta: Meta
}): Promise<RemoteState> {
  const before = await remoteState({ port })
  const { name } = before.remote

  if (before.problem?.by !== 'titan' || !name) {
    return before
  }

  const refused = before.remote.route === 'free' ? await serveOthrys({ port }) : undefined

  if (refused) {
    return {
      remote: before.remote,
      problem: refused,
    }
  }

  if (!before.remote.allowed) {
    const {
      settings,
      revision,
    } = readSettings()
    await saveSettings({
      titanId,
      patch: {
        allowedHosts: [
          ...settings.allowedHosts,
          name,
        ],
      },
      meta: {
        ...meta,
        ifRevision: revision,
      },
    })
  }

  return remoteState({ port })
}

export function remoteIssues({
  remote,
  problem,
}: RemoteState): SetupItem[] {
  if (!problem || remote.tailscale === 'missing') {
    return []
  }

  const {
    missing,
    by,
    fix,
  } = problem

  return [
    {
      name: 'remote-access',
      missing,
      by,
      fix,
    },
  ]
}
