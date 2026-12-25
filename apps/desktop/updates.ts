import type { autoUpdater } from 'electron'

const RELEASES = 'https://api.github.com/repos/leonardourci/othrys/releases?per_page=100'
const CHECK_INTERVAL_MS = 10 * 60_000
const FEED_TIMEOUT_MS = 30_000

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

  const manifestName = `Othrys-mac-${architecture}.json`
  const stable = channel !== 'canary'
  const source = stable
    ? `https://github.com/leonardourci/othrys/releases/latest/download/${manifestName}`
    : RELEASES
  const response = await request(
    source,
    {
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      headers: { Accept: 'application/vnd.github+json' },
    },
  )

  if (response.status === 403 || response.status === 429) {
    console.warn(`GitHub update check is unavailable (${response.status}). Othrys will retry later.`)

    return undefined
  }

  if (stable && response.status === 404) {
    return undefined
  }

  if (!response.ok) {
    throw new Error(`Cannot check GitHub Releases (${response.status})`)
  }

  if (stable) {
    const manifest = await response.json() as { currentRelease?: unknown } | null
    const version = manifest?.currentRelease

    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      throw new Error('Invalid stable Mac update version')
    }

    return `https://github.com/leonardourci/othrys/releases/download/v${version}/${manifestName}`
  }

  const releases = await response.json() as Release[]
  const asset = releases
    .filter(release => !release.draft)
    .flatMap(release => release.assets)
    .find(asset => asset.name === manifestName)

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
  updater: Pick<typeof autoUpdater, 'setFeedURL' | 'checkForUpdates' | 'on'>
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
  let downloadingChannel: string | undefined
  let downloadedChannel: string | undefined
  updater.on(
    'error',
    error => {
      downloadingChannel = undefined
      console.error(
        'Mac update failed',
        error,
      )
    },
  )
  updater.on(
    'update-not-available',
    () => {
      downloadingChannel = undefined
    },
  )
  updater.on(
    'update-downloaded',
    () => {
      downloadedChannel = downloadingChannel
      downloadingChannel = undefined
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

      if (!configuration.enabled || !signed) {
        return
      }

      await updateService().catch(error => {
        console.error(
          'Bundled service update failed',
          error,
        )
      })

      if (downloadedChannel !== configuration.channel && downloadingChannel === undefined) {
        const url = await updateFeed({
          channel: configuration.channel,
          architecture,
          request,
        })

        if (url) {
          const current = await settings()

          if (!current.enabled || current.channel !== configuration.channel) {
            return
          }

          updater.setFeedURL({
            url,
            serverType: 'json',
          })
          downloadingChannel = current.channel

          try {
            updater.checkForUpdates()
          } catch (error) {
            downloadingChannel = undefined
            throw error
          }
        }
      }

      const downloadReady = downloadingChannel === undefined
        && downloadedChannel === configuration.channel

      if (downloadReady && await idle()) {
        const current = await settings()

        if (current.enabled && current.channel === downloadedChannel) {
          install()
        }
      }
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
