import { ensureHomeFormat } from '#store/home-format.ts'
import { installedVersion } from '#cli/version.ts'
import { execFileSync } from 'node:child_process'
import { readSettingsFile } from '#settings/file.ts'
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { DEFAULT_PORT, localToken, readHomeServer } from '#app/server-state.ts'
import { configuredHome, othrysHome } from '#store/paths.ts'
import { desktopServiceMarker, launchdArguments, systemdArguments, setupService, serviceFile, startService } from './service.ts'

const START_RETRY_COUNT = 240
const START_RETRY_MS = 500
const EXECUTABLE_MODE = 0o755
const quote = ({ text }: { text: string }) => `'${text.replaceAll(
  "'",
  "'\\''",
)}'`

function ownedService({
  userHome = homedir(),
  platform = process.platform,
}: {
  userHome?: string
  platform?: NodeJS.Platform
} = {}) {
  try {
    const installed = JSON.parse(readFileSync(
      desktopServiceMarker(),
      'utf8',
    )) as {
      plist?: string
      unit?: string
      node?: string
      cli?: string
    } | null

    if (typeof installed?.node !== 'string' || typeof installed.cli !== 'string') {
      return undefined
    }

    const service = serviceFile({
      platform,
      userHome,
    })
    const plist = readFileSync(
      service.path,
      'utf8',
    )

    if (plist === (platform === 'linux' ? installed.unit : installed.plist)) {
      return {
        ...service,
        plist,
        node: installed.node,
        cli: installed.cli,
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
}

export function installShim({
  node,
  cli,
  userHome,
}: {
  node: string
  cli: string
  userHome: string
}) {
  const shim = join(
    userHome,
    '.local/bin/othrys',
  )
  const command = `#!/bin/sh\nif [ -z "$OTHRYS_HOME" ]; then\n  export OTHRYS_HOME=${quote({ text: configuredHome() })}\nfi\nELECTRON_RUN_AS_NODE=1 exec ${quote({ text: node })} ${quote({ text: cli })} "$@"\n`

  mkdirSync(
    dirname(shim),
    { recursive: true },
  )
  const staging = mkdtempSync(join(
    dirname(shim),
    '.othrys-',
  ))
  const staged = join(
    staging,
    'othrys',
  )

  try {
    writeFileSync(
      staged,
      command,
      { mode: EXECUTABLE_MODE },
    )

    try {
      linkSync(
        staged,
        shim,
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }

      const current = lstatSync(shim).isFile() ? readFileSync(
        shim,
        'utf8',
      ) : ''
      const startsThisInstallation = current.includes(quote({ text: cli }))

      if (!startsThisInstallation) {
        throw new Error(
          `Another othrys command is already at ${shim}. Use that installation, or remove the file and run this again.`,
          { cause: error },
        )
      }

      // The same installation may run on another Node than before.
      renameSync(
        staged,
        shim,
      )
    }
  } finally {
    rmSync(
      staging,
      {
        recursive: true,
        force: true,
      },
    )
  }
}

export async function serverStarted() {
  for (let attempt = 0; attempt <= START_RETRY_COUNT; attempt++) {
    if (attempt > 0) {
      await setTimeout(START_RETRY_MS)
    }

    const server = await readHomeServer()

    if (server) {
      return server
    }
  }

  throw new Error(`Othrys did not start. Read ${join(
    othrysHome(),
    'service.log',
  )}.`)
}

export async function startDesktop({
  node,
  cli,
  userHome = homedir(),
  port = DEFAULT_PORT,
  platform = process.platform,
}: {
  node: string
  cli: string
  userHome?: string
  port?: number
  platform?: NodeJS.Platform
}) {
  ensureHomeFormat()
  const existing = await readHomeServer()
  const owned = ownedService({
    userHome,
    platform,
  })

  if (owned) {
    installShim({
      node: owned.node,
      cli: owned.cli,
      userHome,
    })
  }

  if (existing) {
    return {
      ...existing,
      installed: false,
      owned: owned !== undefined,
    }
  }

  const installed = !existsSync(serviceFile({
    userHome,
    platform,
  }).path)

  if (installed) {
    const options = {
      node,
      userHome,
      port,
      platform,
    }
    setupService({
      ...options,
      preview: true,
    })
    installShim({
      node,
      cli,
      userHome,
    })
    setupService({
      ...options,
      onCreated: ({
        plist,
        unit,
      }) => {
        const marker = desktopServiceMarker()
        const staged = `${marker}.${process.pid}`

        try {
          writeFileSync(
            staged,
            JSON.stringify({
              plist,
              unit,
              node,
              cli,
            }),
            { mode: 0o600 },
          )
          renameSync(
            staged,
            marker,
          )
        } finally {
          rmSync(
            staged,
            { force: true },
          )
        }
      },
    })
  } else {
    await startService({
      platform,
      userHome,
    })
  }

  return {
    ...await serverStarted(),
    installed,
    owned: ownedService({
      userHome,
      platform,
    }) !== undefined,
  }
}

export function stopDesktop({
  platform = process.platform,
  processDirectory = '/proc',
}: {
  platform?: NodeJS.Platform
  processDirectory?: string
} = {}) {
  const owned = ownedService({ platform })
  const uid = process.getuid?.()

  if (!owned || uid === undefined || !readSettingsFile().document.global.desktopStopOnQuit) {
    return false
  }

  if (platform === 'linux') {
    const state = execFileSync(
      'systemctl',
      [
        '--user',
        'show',
        `${owned.label}.service`,
        '--property=FragmentPath',
        '--property=NeedDaemonReload',
        '--property=DropInPaths',
        '--property=MainPID',
      ],
      { encoding: 'utf8' },
    )
    const properties = state.trim().split('\n')

    if (!properties.includes(`FragmentPath=${realpathSync(owned.path)}`)
      || !properties.includes('NeedDaemonReload=no')
      || !properties.includes('DropInPaths=')) {
      return false
    }

    const pid = properties.find(property => property.startsWith('MainPID='))?.slice('MainPID='.length)

    if (!pid || !/^[1-9][0-9]*$/.test(pid)) {
      return false
    }

    let runningArguments: string[]

    try {
      runningArguments = readFileSync(
        join(
          processDirectory,
          pid,
          'cmdline',
        ),
        'utf8',
      ).split('\0')
        .slice(
          0,
          -1,
        )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }

      throw error
    }

    const installedArguments = systemdArguments({ text: owned.plist })

    if (runningArguments.length !== installedArguments.length
      || runningArguments.some((
        argument,
        index,
      ) => argument !== installedArguments[index])) {
      return false
    }

    execFileSync(
      'systemctl',
      [
        '--user',
        'stop',
        `${owned.label}.service`,
      ],
    )

    return true
  }

  const target = `gui/${uid}/${owned.label}`
  let job: string

  try {
    job = execFileSync(
      'launchctl',
      [
        'print',
        target,
      ],
      {
        encoding: 'utf8',
        stdio: 'pipe',
      },
    )
  } catch (error) {
    if ((error as { status?: number }).status === 113) {
      return false
    }

    throw error
  }

  const lines = job.split('\n').map(line => line.trim())
  const fromInstalledPlist = lines.includes(`path = ${realpathSync(owned.path)}`)
  const argumentsStart = lines.indexOf('arguments = {') + 1
  const argumentsEnd = lines.indexOf(
    '}',
    argumentsStart,
  )
  const loadedArguments = lines.slice(
    argumentsStart,
    argumentsEnd,
  )
  const installedArguments = launchdArguments({ text: owned.plist })
    .map(argument => argument.trim())
  const sameArguments = argumentsStart > 0 && argumentsEnd >= argumentsStart
    && loadedArguments.length === installedArguments.length
    && loadedArguments.every((
      argument,
      index,
    ) => argument === installedArguments[index])

  if (!fromInstalledPlist || !sameArguments) {
    return false
  }

  execFileSync(
    'launchctl',
    [
      'bootout',
      target,
    ],
  )

  return true
}

function matchesDesktopService({
  node,
  cli,
}: {
  node: string
  cli: string
}) {
  const owned = ownedService()

  if (!owned) {
    return false
  }

  try {
    return realpathSync(owned.node) === realpathSync(node)
      && realpathSync(owned.cli) === realpathSync(cli)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }

    throw error
  }
}

export function ownsDesktopProcess() {
  const cli = process.argv[1]

  return process.env.OTHRYS_SERVICE_ROLE === 'application' && !!cli && matchesDesktopService({
    node: process.execPath,
    cli,
  })
}

export async function updateDesktopService({
  node,
  cli,
}: {
  node: string
  cli: string
}) {
  if (!readSettingsFile().document.global.desktopUpdates || !matchesDesktopService({
    node,
    cli,
  })) {
    return 'unchanged'
  }

  const server = await readHomeServer()

  if (!server) {
    return 'unchanged'
  }

  const response = await fetch(
    `http://127.0.0.1:${server.port}/api/desktop-update`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ version: installedVersion() }),
      signal: AbortSignal.timeout(5000),
    },
  )

  if (!response.ok) {
    throw new Error(`Cannot update the bundled service (${response.status})`)
  }

  return (await response.json() as { update: string }).update
}
