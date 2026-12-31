import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { readdir, rename, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '#app/run-process.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { hiddenApps } from './never-open.ts'

// KEEP: A new version changes what agents read and what the rules see, so it moves only after a try on a throwaway Mac.
const RELEASE = {
  version: '0.90.0',
  bytes: 61_228_204,
  sha256: 'ab79aeb201ff32022964fe2ba53ec0eeb17c1741d8be322a76bdfb64a1c38668',
  url: 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.90.0/cua-driver-rs-0.90.0-darwin-universal.tar.gz',
}
const BUNDLE_ID = 'com.trycua.driver'
const SIGNED_BY_CUA = `=anchor apple generic and identifier "${BUNDLE_ID}" and certificate leaf[subject.OU] = "YCK386LBJ7"`
const APP = 'CuaDriver.app'
const PROGRAM = 'Contents/MacOS/cua-driver'
const DOWNLOAD_MS = 10 * 60_000
const UNPACK_MS = 2 * 60_000
const COMMAND_MS = 20_000
// KEEP: macOS checks a new app before its first start.
const START_MS = 60_000
const START_POLL_MS = 100
const WINDOW_READ_LIMIT_MS = 10_000
const VERSION = /^\d+\.\d+\.\d+$/
const HOLDS_POLICY = /user policy: configured=true, active=true/

const ALLOWED_TOOLS = [
  'bring_to_front',
  'check_permissions',
  'click',
  'drag',
  'end_session',
  'get_window_state',
  'hover',
  'invoke_menu',
  'launch_app',
  'list_apps',
  'list_windows',
  'press_key',
  'run_steps',
  'screen_lock',
  'scroll',
  'set_value',
  'set_window_frame',
  'start_session',
  'type_text',
]
const NO_REPORTS = {
  CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
  CUA_TELEMETRY: '0',
  DO_NOT_TRACK: '1',
}

export type Permissions = {
  accessibility: boolean
  screenRecording: boolean
}

const folder = () => join(
  othrysHome(),
  'computer',
)

const versionFolder = () => join(
  folder(),
  RELEASE.version,
)

const socketPath = () => join(
  versionFolder(),
  'driver.sock',
)

const policyPath = () => join(
  versionFolder(),
  'policy.json',
)

const ownDriver = () => process.env.OTHRYS_COMPUTER_DRIVER

const appPath = () => join(
  versionFolder(),
  APP,
)

const binaryPath = () => ownDriver() ?? join(
  appPath(),
  PROGRAM,
)

export const driverVersion = RELEASE.version
export const driverBytes = RELEASE.bytes

export const driverRunsHere = () => ownDriver() !== undefined || process.platform === 'darwin'

export const driverInstalled = () => existsSync(binaryPath())

// KEEP: The owner agreed to the download when an earlier version of it is here.
export const driverOutdated = () => !driverInstalled() && existsSync(folder())
  && readdirSync(folder()).some(name => VERSION.test(name) && existsSync(join(
    folder(),
    name,
    APP,
  )))

const unavailable = ({
  message,
  cause,
}: {
  message: string
  cause?: unknown
}) => new TitanError({
  code: 'UNAVAILABLE',
  message,
  help: ['Open Settings > Computer use to see what is missing'],
  cause,
})

async function download({
  release,
  path,
  progress,
}: {
  release: typeof RELEASE
  path: string
  progress({ bytes }: { bytes: number }): void
}): Promise<void> {
  const response = await fetch(
    release.url,
    { signal: AbortSignal.timeout(DOWNLOAD_MS) },
  )

  if (!response.ok || !response.body) {
    throw unavailable({ message: `the driver could not be downloaded (${response.status})` })
  }

  const hash = createHash('sha256')
  const file = createWriteStream(
    path,
    { mode: 0o600 },
  )
  let bytes = 0

  const checked = async function* () {
    for await (const chunk of response.body!) {
      hash.update(chunk)
      bytes += chunk.byteLength
      progress({ bytes })
      yield chunk
    }
  }

  await pipeline(
    checked,
    file,
  )

  if (hash.digest('hex') !== release.sha256) {
    throw unavailable({ message: 'the downloaded driver is not the one Othrys knows, so it was not installed' })
  }
}

const run = async ({
  command,
  args,
  timeout,
  failure,
}: {
  command: string
  args: string[]
  timeout: number
  failure: string
}): Promise<string> => {
  const {
    status,
    stdout,
    stderr,
  } = await runProcess({
    command,
    args,
    timeout,
    cacheMs: 0,
  })

  if (status !== 0) {
    throw unavailable({
      message: failure,
      cause: new Error(stderr),
    })
  }

  return stdout
}

const driverCommand = ({
  args,
  socket = socketPath(),
}: {
  args: string[]
  socket?: string
}) => runProcess({
  command: binaryPath(),
  args: [
    ...args,
    '--socket',
    socket,
  ],
  env: {
    ...process.env,
    ...NO_REPORTS,
  },
  timeout: COMMAND_MS,
  cacheMs: 0,
})

async function removeOtherVersions(): Promise<void> {
  const names = await readdir(folder())

  for (const name of names.filter(name => VERSION.test(name) && name !== RELEASE.version)) {
    const old = join(
      folder(),
      name,
    )
    const socket = join(
      old,
      'driver.sock',
    )

    if (existsSync(socket)) {
      await driverCommand({
        args: ['stop'],
        socket,
      })
    }

    await rm(
      old,
      {
        recursive: true,
        force: true,
      },
    )
  }
}

export async function installDriver({
  release = RELEASE,
  progress,
}: {
  release?: typeof RELEASE
  progress({ bytes }: { bytes: number }): void
}): Promise<void> {
  const unpacked = join(
    folder(),
    `download-${randomUUID()}`,
  )
  const archive = join(
    unpacked,
    'driver.tar.gz',
  )
  privateDir({ dir: unpacked })

  try {
    await download({
      release,
      path: archive,
      progress,
    })
    await run({
      command: '/usr/bin/tar',
      args: [
        '-xzf',
        archive,
        '-C',
        unpacked,
        '--strip-components=1',
      ],
      timeout: UNPACK_MS,
      failure: 'the downloaded driver could not be unpacked',
    })
    const app = join(
      unpacked,
      APP,
    )
    await run({
      command: '/usr/bin/codesign',
      args: [
        '--verify',
        '--deep',
        '--strict',
        `-R${SIGNED_BY_CUA}`,
        app,
      ],
      timeout: UNPACK_MS,
      failure: 'the downloaded driver is not signed by its maker, so it was not installed',
    })
    // KEEP: Said again in the driver's own settings: macOS may reopen it without the variables Othrys starts it with.
    await run({
      command: join(
        app,
        PROGRAM,
      ),
      args: [
        'telemetry',
        'disable',
      ],
      timeout: COMMAND_MS,
      failure: 'the driver could not be told to send no usage reports',
    })
    privateDir({ dir: versionFolder() })
    await rm(
      appPath(),
      {
        recursive: true,
        force: true,
      },
    )
    await rename(
      app,
      appPath(),
    )
  } finally {
    await rm(
      unpacked,
      {
        recursive: true,
        force: true,
      },
    )
  }

  await removeOtherVersions()
}

function policyText({ neverOpen }: { neverOpen: string[] }): string {
  const {
    passwordManagers,
    apps,
  } = hiddenApps({ entries: neverOpen })

  // KEEP: The driver refuses a policy that hides nothing, and checks connections only against a list. No agent needs the driver's own window.
  return JSON.stringify({
    allow: { tools: ALLOWED_TOOLS },
    excluded_apps: {
      password_managers: passwordManagers,
      exclude_bundle_ids: [
        BUNDLE_ID,
        ...apps,
      ],
    },
  })
}

const answers = () => new Promise<boolean>(resolve => {
  const socket = connect({ path: socketPath() })

  const settle = ({ open }: { open: boolean }) => {
    socket.destroy()
    resolve(open)
  }

  socket.once(
    'connect',
    () => settle({ open: true }),
  )
  socket.once(
    'error',
    () => settle({ open: false }),
  )
})

// KEEP: After the Screen Recording switch macOS reopens the driver by itself, on this socket but without its policy.
async function holdsPolicy(): Promise<boolean> {
  const { stdout } = await driverCommand({ args: ['status'] })

  return HOLDS_POLICY.test(stdout)
}

export async function stopDriver(): Promise<void> {
  if (await answers()) {
    await driverCommand({ args: ['stop'] })
  }
}

// KEEP: macOS ties the two permissions to the app that the system itself opened, so `open` starts it, by its exact path.
async function launch({ askOwner }: { askOwner: boolean }): Promise<void> {
  const serve = [
    'serve',
    '--socket',
    socketPath(),
    '--no-automation-prompts',
    ...askOwner ? [] : ['--no-permissions-gate'],
  ]
  const variables = {
    ...NO_REPORTS,
    CUA_DRIVER_POLICY_FILE: policyPath(),
  }

  if (ownDriver()) {
    const child = spawn(
      binaryPath(),
      serve,
      {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          ...variables,
        },
      },
    )
    await once(
      child,
      'spawn',
    )
    child.unref()

    return
  }

  await run({
    command: '/usr/bin/open',
    args: [
      '-n',
      '-g',
      ...Object.entries(variables).flatMap(([
        name,
        value,
      ]) => [
        '--env',
        `${name}=${value}`,
      ]),
      appPath(),
      '--args',
      ...serve,
    ],
    timeout: COMMAND_MS,
    failure: 'the driver did not start',
  })
}

// KEEP: The driver refuses everything once its policy file differs from the one it started with, so a change stops it first.
export async function writePolicy({ neverOpen }: { neverOpen: string[] }): Promise<void> {
  privateDir({ dir: versionFolder() })
  const policy = policyText({ neverOpen })
  const isSame = existsSync(policyPath()) && readFileSync(
    policyPath(),
    'utf8',
  ) === policy

  if (isSame) {
    return
  }

  await stopDriver()
  replaceFile({
    path: policyPath(),
    text: policy,
  })
}

interface DriverSettings {
  get_window_state?: { timeout_ms?: number }
}

const settingsPath = () => join(
  homedir(),
  '.cua-driver',
  'config.json',
)

const isObject = ({ value }: { value: unknown }) => typeof value === 'object'
  && value !== null
  && !Array.isArray(value)

function driverSettings(): DriverSettings | undefined {
  if (!existsSync(settingsPath())) {
    return {}
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(readFileSync(
      settingsPath(),
      'utf8',
    ))
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }

  if (!isObject({ value: parsed })) {
    return undefined
  }

  const settings = parsed as DriverSettings

  if (settings.get_window_state !== undefined && !isObject({ value: settings.get_window_state })) {
    return undefined
  }

  return settings
}

// KEEP: The driver reads this limit only from its own settings, and only when it starts.
function giveTimeToRead(): void {
  const settings = driverSettings()

  if (!settings || settings.get_window_state?.timeout_ms !== undefined) {
    return
  }

  const path = settingsPath()
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  replaceFile({
    path: existsSync(path) ? realpathSync(path) : path,
    text: JSON.stringify(
      {
        ...settings,
        get_window_state: {
          ...settings.get_window_state,
          timeout_ms: WINDOW_READ_LIMIT_MS,
        },
      },
      undefined,
      2,
    ),
  })
}

export async function startDriver({
  neverOpen,
  askOwner = false,
}: {
  neverOpen: string[]
  askOwner?: boolean
}): Promise<void> {
  await writePolicy({ neverOpen })

  if (await answers()) {
    if (!askOwner && await holdsPolicy()) {
      return
    }

    await stopDriver()
  }

  giveTimeToRead()
  await launch({ askOwner })
  const deadline = Date.now() + START_MS

  while (!await answers()) {
    if (Date.now() > deadline) {
      throw unavailable({ message: 'the driver did not answer after its start' })
    }

    await delay(START_POLL_MS)
  }
}

export async function readPermissions(): Promise<Permissions | undefined> {
  const { stdout } = await driverCommand({
    args: [
      'permissions',
      'status',
      '--json',
    ],
  })

  try {
    const {
      accessibility,
      screen_recording: screenRecording,
    } = JSON.parse(stdout) as Record<string, unknown>

    return {
      accessibility: accessibility === true,
      screenRecording: screenRecording === true,
    }
  } catch {
    return undefined
  }
}

export const openDriverLink = ({ alone }: { alone: boolean }) => spawn(
  binaryPath(),
  [
    'mcp',
    ...alone ? ['--direct'] : [
      '--socket',
      socketPath(),
    ],
    '--image-format',
    'jpeg',
    '--image-quality',
    '75',
  ],
  {
    stdio: [
      'pipe',
      'pipe',
      'ignore',
    ],
    env: {
      ...process.env,
      ...NO_REPORTS,
      CUA_DRIVER_POLICY_FILE: policyPath(),
    },
  },
)
