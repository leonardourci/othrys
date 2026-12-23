const LAST_SECTION = 'othrys:settings-section'

export const SETTINGS_PATH = /^\/settings\/(?:([a-z-]+)\/)?$/
const TITAN_SETTINGS_PATH = /^(\/titan\/[a-z0-9._-]+\/)settings\/(?:([a-z-]+)\/)?$/

export const sectionOf = ({ pathname }: { pathname: string }) => SETTINGS_PATH.exec(pathname)?.[1] ?? ''

export const sectionUrl = ({ section }: { section: string }) => `/settings/${section && `${section}/`}`

export const titanInPath = ({ pathname }: { pathname: string }) =>
  /^\/titan\/([^/]+)\//.exec(pathname)?.[1]

// The page Settings was opened over, kept with its history entry so a reload still knows it.
export const settingsOrigin = (): string | undefined => history.state?.settingsOrigin

// Links from before Settings had its own address name the Titan it was opened from.
export function moveOldSettingsAddress() {
  const [
    , origin,
    section = '',
  ] = TITAN_SETTINGS_PATH.exec(location.pathname) ?? []

  if (origin) {
    history.replaceState(
      { settingsOrigin: origin },
      '',
      sectionUrl({ section }),
    )
  }
}

function reportStorageError({ error }: { error: unknown }) {
  if (!(error instanceof DOMException) || ![
    'SecurityError',
    'QuotaExceededError',
  ].includes(error.name)) {
    throw error
  }

  console.warn(
    'Cannot persist the last Settings section',
    error,
  )
}

export function lastSection() {
  try {
    return localStorage.getItem(LAST_SECTION)
  } catch (error) {
    reportStorageError({ error })

    return null
  }
}

export function rememberSection({ section }: { section: string }) {
  try {
    localStorage.setItem(
      LAST_SECTION,
      section,
    )
  } catch (error) {
    reportStorageError({ error })
  }
}
