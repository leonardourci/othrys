import { desktopProfile, START_PAGE } from './profile.ts'
import { limitPermissions } from './permissions.ts'
import { desktopUpdates } from './updates.ts'
import { autoUpdater, app, BrowserWindow, systemPreferences, dialog, Menu, nativeTheme, shell, type Event, type WebContentsWillNavigateEventParams } from 'electron'
import { realpath, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { installDesktopApp, installLinuxDesktopApp } from './install.ts'

const LOCAL_RUNTIME_TIMEOUT_MS = 180_000

const run = promisify(execFile)
let ownsService = false
let quitting = false
let connectingLocal: Promise<void> | undefined
const runtime = join(
  import.meta.dirname,
  'server/dist/setup/desktop-entry.js',
)

async function localRuntime({ action }: { action: string }) {
  return run(
    process.execPath,
    [
      runtime,
      action,
    ],
    {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
      },
      timeout: LOCAL_RUNTIME_TIMEOUT_MS,
    },
  )
}

async function startLocal() {
  const { stdout } = await localRuntime({ action: 'start' })
  const result = JSON.parse(stdout) as {
    url: string
    installed: boolean
    owned: boolean
  }
  ownsService = result.owned
  server = result.url

  if (result.installed) {
    server += '?setup=1'
  }
}

function connectLocal() {
  if (!connectingLocal) {
    connectingLocal = startLocal().then(connect)
      .catch(async error => {
        await showConnection({
          offline: true,
          error: (error as Error).message,
        })
      })
      .finally(() => {
        connectingLocal = undefined
      })
  }

  return connectingLocal
}

const bootstrap = pathToFileURL(join(
  import.meta.dirname,
  START_PAGE,
)).href
const ABORTED_NAVIGATION = -3
const preferences = () => join(
  app.getPath('userData'),
  'server.json',
)
let window: BrowserWindow | undefined
let server: string | undefined
const connectedServerOrigin = () => server ? new URL(server).origin : undefined
let savingServer = false
const TOP_BAR_HEIGHT = 49
const systemBackground = () => nativeTheme.shouldUseDarkColors ? '#0e0f11' : '#ffffff'

function titleBar() {
  if (process.platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset' as const,
      titleBarOverlay: { height: TOP_BAR_HEIGHT },
      trafficLightPosition: {
        x: 14,
        y: 17,
      },
    }
  }

  return {
    titleBarStyle: 'hidden' as const,
    titleBarOverlay: {
      color: systemBackground(),
      height: TOP_BAR_HEIGHT,
    },
  }
}

function isWebAddress({ address }: { address: URL }) {
  return address.protocol === 'http:' || address.protocol === 'https:'
}

function serverAddress({ value }: { value: string }) {
  const address = new URL(value)

  if (!isWebAddress({ address }) || address.username || address.password) {
    throw new Error('Invalid Othrys server address')
  }

  if (address.origin === 'https://localhost') {
    throw new Error('The local app origin is not an Othrys server.')
  }

  address.hash = ''
  address.search = ''

  return address.href
}

async function showConnection({
  offline = false,
  error,
}: {
  offline?: boolean
  error?: string
} = {}) {
  const parameters = new URLSearchParams()

  if (process.platform === 'darwin' || process.platform === 'linux') {
    parameters.set(
      'local',
      '1',
    )
  }

  if (server) {
    parameters.set(
      'server',
      server,
    )
  }

  if (offline) {
    parameters.set(
      'offline',
      '1',
    )
  }

  if (error) {
    parameters.set(
      'error',
      error,
    )
  }

  await window?.loadURL(`${bootstrap}?${parameters}`)
}

async function connect() {
  if (!server) {
    await showConnection()

    return
  }

  try {
    await window?.loadURL(server)
  } catch (error) {
    console.error(
      'Othrys connection failed',
      error,
    )
  }
}

async function saveServer({ value }: { value: string }) {
  if (savingServer) {
    return
  }

  savingServer = true

  try {
    const address = serverAddress({ value })
    const file = preferences()
    const pending = `${file}.next`
    await writeFile(
      pending,
      JSON.stringify(address),
    )
    await rename(
      pending,
      file,
    )
    server = address
    await connect()
  } catch (error) {
    console.error(
      'Cannot save Othrys server',
      error,
    )
    await showConnection({ offline: true })
  } finally {
    savingServer = false
  }
}

function external({ url }: { url: string }) {
  const address = new URL(url)

  if (isWebAddress({ address })) {
    void shell.openExternal(address.href).catch(console.error)
  }
}

async function createWindow() {
  if (window) {
    return
  }

  let startupFailure: string | undefined

  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      await startLocal()
    } catch (error) {
      console.error(error)
      startupFailure = (error as Error).message
    }
  }

  if (window) {
    return
  }

  window = new BrowserWindow({
    title: 'Othrys',
    width: 1200,
    height: 850,
    ...titleBar(),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:othrys',
    },
  })
  const contents = window.webContents
  limitPermissions({
    session: contents.session,
    origin: connectedServerOrigin,
    requestMicrophone: () => process.platform === 'darwin'
      ? systemPreferences.askForMediaAccess('microphone')
      : Promise.resolve(true),
  })

  // eslint-disable-next-line othrys/object-params -- Electron owns these positional arguments.
  function failedNavigation(
    _event: Event,
    code: number,
    _description: string,
    url: string,
    mainFrame: boolean,
  ) {
    const remote = url.startsWith('http:') || url.startsWith('https:')

    if (mainFrame && remote && code !== ABORTED_NAVIGATION) {
      void showConnection({ offline: true }).catch(console.error)
    }
  }

  if (process.platform === 'linux') {
    window.setMenuBarVisibility(false)
    contents.on(
      'did-change-theme-color',
      (
        _event,
        color,
      ) => window?.setTitleBarOverlay({ color: color ?? systemBackground() }),
    )
  }

  contents.on(
    'did-fail-load',
    failedNavigation,
  )
  contents.setWindowOpenHandler(({ url }) => {
    external({ url })

    return { action: 'deny' }
  })

  function navigate({
    event,
    redirect,
  }: {
    event: Event<WebContentsWillNavigateEventParams>
    redirect: boolean
  }) {
    if (!event.isMainFrame) {
      return
    }

    const current = contents.getURL().split('?')[0]
    const destination = new URL(event.url)

    if (current === bootstrap && destination.protocol === 'othrys:' && destination.host === 'retry') {
      event.preventDefault()
      void connectLocal().catch(console.error)

      return
    }

    if (current === bootstrap && destination.protocol === 'othrys:' && destination.host === 'connect') {
      event.preventDefault()
      void saveServer({ value: destination.searchParams.get('server') ?? '' }).catch(console.error)

      return
    }

    const sameServer = isWebAddress({ address: destination })
      && destination.origin === connectedServerOrigin()

    if (!sameServer) {
      event.preventDefault()

      if (redirect) {
        void showConnection({ offline: true }).catch(console.error)
      } else {
        external({ url: event.url })
      }
    }
  }

  contents.on(
    'will-navigate',
    event => navigate({
      event,
      redirect: false,
    }),
  )
  contents.on(
    'will-redirect',
    event => navigate({
      event,
      redirect: true,
    }),
  )
  contents.session.webRequest.onCompleted(
    {
      urls: [
        'http://*/*',
        'https://*/*',
      ],
    },
    ({
      webContentsId,
      resourceType,
      statusCode,
    }) => {
      if (webContentsId === contents.id && resourceType === 'mainFrame' && statusCode >= 500) {
        void showConnection({ offline: true }).catch(console.error)
      }
    },
  )
  window.on(
    'closed',
    () => {
      window = undefined
    },
  )

  if (startupFailure !== undefined) {
    await showConnection({
      offline: true,
      error: startupFailure,
    })

    return
  }

  await connect()
}

app.setName('Othrys')
app.setPath(
  'userData',
  desktopProfile({
    home: process.env.OTHRYS_HOME,
    userHome: homedir(),
    standard: app.getPath('userData'),
  }),
)

const primaryInstance = app.requestSingleInstanceLock()

if (!primaryInstance) {
  app.quit()
}

app.on(
  'second-instance',
  (
    _event,
    args,
  ) => {
    if (args.includes('--othrys-relaunch')) {
      quitting = true
      app.relaunch()
      app.quit()

      return
    }

    window?.show()
    window?.focus()
  },
)

void app.whenReady().then(async () => {
  if (!primaryInstance) {
    return
  }

  const existing = (process.platform === 'darwin' || process.platform === 'linux')
    ? JSON.parse((await localRuntime({ action: 'probe' })).stdout)
    : null

  if (process.platform === 'darwin' && !existing && app.isPackaged) {
    const bundle = dirname(dirname(dirname(process.execPath)))
    const installed = await installDesktopApp({
      bundle,
      userHome: homedir(),
    })

    if (installed !== bundle) {
      app.relaunch({
        execPath: join(
          installed,
          'Contents/MacOS/Othrys',
        ),
      })
      app.quit()

      return
    }
  }

  if (process.platform === 'linux' && !existing && app.isPackaged) {
    const bundle = await realpath(dirname(process.execPath))
    const installed = await installLinuxDesktopApp({
      bundle,
      userHome: homedir(),
    })

    if (installed !== bundle) {
      app.relaunch({
        execPath: join(
          installed,
          'Othrys',
        ),
      })
      app.quit()

      return
    }
  }

  process.env.PATH = [
    join(
      homedir(),
      '.local/bin',
    ),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    process.env.PATH,
  ].filter(Boolean).join(':')
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Othrys',
      submenu: [
        {
          label: 'Set up Othrys…',
          accelerator: 'CmdOrCtrl+Shift+,',
          click: () => {
            if (server) {
              void window?.loadURL(`${server.split('?')[0]}?setup=1`).catch(console.error)
            } else {
              void showConnection().catch(console.error)
            }
          },
        },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]))
  await createWindow()

  if (process.platform === 'darwin' && app.isPackaged) {
    const signature = await run(
      'codesign',
      [
        '-dv',
        '--verbose=4',
        dirname(dirname(dirname(process.execPath))),
      ],
    ).catch(error => {
      console.error(
        'Could not read the Othrys app signature',
        error,
      )

      return undefined
    })

    if (!signature) {
      return
    }

    const signed = /TeamIdentifier=[A-Z0-9]{10}\b/.test(signature.stderr)
    const updates = desktopUpdates({
      updater: autoUpdater,
      architecture: process.arch,
      signed,
      settings: async () => JSON.parse((await localRuntime({ action: 'settings' })).stdout),
      updateService: () => localRuntime({ action: 'update-service' }),
      idle: async () => {
        if (!server) {
          return false
        }

        const response = await fetch(
          new URL(
            '/health',
            server,
          ),
          { signal: AbortSignal.timeout(1000) },
        )
        const health = await response.json() as { midTurn?: boolean }

        return response.ok && health.midTurn === false
      },
      install: () => {
        quitting = true
        autoUpdater.quitAndInstall()
      },
    })
    await updates.check().catch(console.error)
  }
})
  .catch(error => {
    console.error(error)

    if (window) {
      void showConnection({
        offline: true,
        error: (error as Error).message,
      }).catch(console.error)

      return
    }

    dialog.showErrorBox(
      'Othrys could not start',
      (error as Error).message,
    )
    app.quit()
  })
app.on(
  'before-quit',
  event => {
    if (!ownsService || quitting) {
      return
    }

    event.preventDefault()
    quitting = true
    void localRuntime({ action: 'stop' }).catch(console.error)
      .finally(() => app.quit())
  },
)
app.on(
  'activate',
  () => {
    if (app.isReady() && !window) {
      void createWindow().catch(console.error)
    }
  },
)
app.on(
  'window-all-closed',
  () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  },
)
