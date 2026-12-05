import { execFileSync } from 'node:child_process'
import { readSettingsFile } from '#settings/file.ts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { DEFAULT_PORT, readHomeServer } from '#core/server-state.ts'
import { othrysHome } from '#store/paths.ts'
import { setupService, serviceFile, startService } from './service.ts'

const START_ATTEMPTS = 120
const START_RETRY_MS = 500
const EXECUTABLE_MODE = 0o755
const quote = ({ text }: { text: string }) => `'${text.replaceAll(
  "'",
  "'\\''",
)}'`

const markerPath = () => join(
  othrysHome(),
  'desktop-service.json',
)

export function desktopOwnsService() {
  if (!existsSync(markerPath()) || !existsSync(serviceFile({ platform: 'darwin' }).path)) {
    return false
  }

  const installed = JSON.parse(readFileSync(
    markerPath(),
    'utf8',
  )) as { plist: string }

  return readFileSync(
    serviceFile({ platform: 'darwin' }).path,
    'utf8',
  ) === installed.plist
}

function installShim({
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
  const command = `#!/bin/sh\nif [ -z "$OTHRYS_HOME" ]; then\n  export OTHRYS_HOME=${quote({ text: othrysHome() })}\nfi\nELECTRON_RUN_AS_NODE=1 exec ${quote({ text: node })} ${quote({ text: cli })} "$@"\n`

  if (existsSync(shim)) {
    if (readFileSync(
      shim,
      'utf8',
    ) !== command) {
      throw new Error(`An othrys command already exists at ${shim}. Start that installation before opening the app.`)
    }

    return
  }

  mkdirSync(
    dirname(shim),
    { recursive: true },
  )
  writeFileSync(
    shim,
    command,
    {
      mode: EXECUTABLE_MODE,
      flag: 'wx',
    },
  )
}

export async function startDesktop({
  node,
  cli,
  userHome = homedir(),
  port = DEFAULT_PORT,
}: {
  node: string
  cli: string
  userHome?: string
  port?: number
}) {
  const existing = await readHomeServer()

  if (existing) {
    if (desktopOwnsService()) {
      const runtime = JSON.parse(readFileSync(
        markerPath(),
        'utf8',
      )) as {
        node: string
        cli: string
      }
      installShim({
        ...runtime,
        userHome,
      })
    }

    return {
      ...existing,
      installed: false,
      owned: desktopOwnsService(),
    }
  }

  if (!existsSync(serviceFile({
    userHome,
    platform: 'darwin',
  }).path)) {
    installShim({
      node,
      cli,
      userHome,
    })
    const options = {
      node,
      userHome,
      port,
      platform: 'darwin' as const,
    }
    const preview = setupService({
      ...options,
      preview: true,
    })
    mkdirSync(
      othrysHome(),
      {
        recursive: true,
        mode: 0o700,
      },
    )
    writeFileSync(
      markerPath(),
      JSON.stringify({
        plist: preview.plist,
        node,
        cli,
      }),
      { mode: 0o600 },
    )
    setupService(options)
  } else {
    await startService({
      platform: 'darwin',
      userHome,
    })
  }

  for (let attempt = 0; attempt < START_ATTEMPTS; attempt++) {
    const server = await readHomeServer()

    if (server) {
      return {
        ...server,
        installed: true,
        owned: desktopOwnsService(),
      }
    }

    await setTimeout(START_RETRY_MS)
  }

  throw new Error(`Othrys did not start. Read ${join(
    othrysHome(),
    'service.log',
  )}.`)
}

export function stopDesktop() {
  if (!desktopOwnsService() || !readSettingsFile().document.global.desktopStopOnQuit) {
    return false
  }

  execFileSync(
    'launchctl',
    [
      'bootout',
      `gui/${process.getuid!()}/${serviceFile({ platform: 'darwin' }).label}`,
    ],
  )

  return true
}
