import type { autoUpdater } from 'electron'

const RELEASES = 'https://api.github.com/repos/leonardourci/othrys/releases?per_page=100'
const CHECK_INTERVAL_MS = 10 * 60_000

type Release = {
  draft: boolean
  prerelease: boolean
  assets: {
    name: string
    browser_download_url: string
  }[]
}

export async function updateFeed({
  channel,
  architecture,
  request = fetch,
}: {
  channel: string
  architecture: string
  request?: typeof fetch
}) {
  if (architecture !== 'arm64' && architecture !== 'x64') {
    throw new Error('Unsupported Mac architecture')
  }

  const response = await request(
    RELEASES,
    {
      signal: AbortSignal.timeout(30_000),
      headers: { Accept: 'application/vnd.github+json' },
    },
  )

  if (!response.ok) {
    throw new Error(`Cannot check GitHub Releases (${response.status})`)
  }

  const releases = await response.json() as Release[]
  const release = releases.find(item => !item.draft && (channel === 'canary' || !item.prerelease)
    && item.assets.some(asset => asset.name === `Othrys-mac-${architecture}.json`))
  const asset = release?.assets.find(item => item.name === `Othrys-mac-${architecture}.json`)

  if (!asset) {
    return undefined
  }

  const url = new URL(asset.browser_download_url)

  if (url.origin !== 'https://github.com' || !url.pathname.startsWith('/leonardourci/othrys/releases/download/')) {
    throw new Error('Unexpected Mac update feed address')
  }

  return url.href
}

export function desktopUpdates({
  updater,
  architecture,
  signed,
  settings,
  idle,
  install,
  updateService,
  request = fetch,
}: {
  updater: {
    // eslint-disable-next-line othrys/object-params -- Electron owns this event API.
    on(
      event: string,
      // eslint-disable-next-line othrys/object-params -- Electron supplies event arguments.
      listener: (...args: unknown[]) => void
    ): unknown
    setFeedURL: typeof autoUpdater.setFeedURL
    checkForUpdates: typeof autoUpdater.checkForUpdates
  }
  architecture: string
  signed: boolean
  settings(): Promise<{
    enabled: boolean
    channel: string
  }>
  idle(): Promise<boolean>
  install(): void
  updateService(): Promise<unknown>
  request?: typeof fetch
}) {
  let checking = false
  let downloading = false
  let downloaded = false
  updater.on(
    'error',
    error => {
      downloading = false
      console.error(
        'Mac update failed',
        error,
      )
    },
  )
  updater.on(
    'update-not-available',
    () => {
      downloading = false
    },
  )
  updater.on(
    'update-downloaded',
    () => {
      downloading = false
      downloaded = true
      void check().catch(console.error)
    },
  )

  async function check() {
    if (checking) {
      return
    }

    checking = true

    try {
      const configuration = await settings()

      if (!configuration.enabled) {
        return
      }

      await updateService()

      if (!signed) {
        return
      }

      if (downloaded) {
        if (await idle()) {
          install()
        }

        return
      }

      if (downloading) {
        return
      }

      const url = await updateFeed({
        channel: configuration.channel,
        architecture,
        request,
      })

      if (url) {
        updater.setFeedURL({
          url,
          serverType: 'json',
        })
        downloading = true
        updater.checkForUpdates()
      }
    } catch (error) {
      downloading = false
      throw error
    } finally {
      checking = false
    }
  }

  const timer = setInterval(
    () => {
      void check().catch(console.error)
    },
    CHECK_INTERVAL_MS,
  )
  timer.unref()

  return {
    check,
    close: () => clearInterval(timer),
  }
}
