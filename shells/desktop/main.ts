import { app, BrowserWindow, Menu, shell, type Event, type WebContentsWillNavigateEventParams } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const bootstrap = pathToFileURL(join(
  import.meta.dirname,
  'ui/index.html',
)).href
const ABORTED_NAVIGATION = -3
const preferences = () => join(
  app.getPath('userData'),
  'server.json',
)
let window: BrowserWindow | undefined
let server: string | undefined
let savingServer = false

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

async function showConnection({ offline = false }: { offline?: boolean } = {}) {
  const parameters = new URLSearchParams()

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

  try {
    const saved: unknown = JSON.parse(await readFile(
      preferences(),
      'utf8',
    ))

    if (typeof saved === 'string') {
      server = serverAddress({ value: saved })
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error(
        'Cannot read saved Othrys server',
        error,
      )
    }
  }

  if (window) {
    return
  }

  window = new BrowserWindow({
    title: 'Othrys',
    width: 1200,
    height: 850,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:othrys',
    },
  })
  const contents = window.webContents
  // eslint-disable-next-line othrys/object-params
  contents.session.setPermissionRequestHandler((
    _contents,
    _permission,
    callback,
  ) => callback(false))
  contents.session.setPermissionCheckHandler(() => false)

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

    if (current === bootstrap && destination.protocol === 'othrys:' && destination.host === 'connect') {
      event.preventDefault()
      void saveServer({ value: destination.searchParams.get('server') ?? '' }).catch(console.error)

      return
    }

    const serverOrigin = server ? new URL(server).origin : undefined
    const sameServer = isWebAddress({ address: destination }) && destination.origin === serverOrigin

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
  await connect()
}

void app.whenReady().then(async () => {
  app.setName('Othrys')
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Othrys',
      submenu: [
        {
          label: 'Change server…',
          click: () => {
            void showConnection().catch(console.error)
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
})
  .catch(error => {
    console.error(error)
    app.quit()
  })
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
