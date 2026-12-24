const LAST_SECTION = 'othrys:settings-section'

export const SETTINGS_PATH = /^\/settings\/(?:([a-z-]+)\/)?$/
const TITAN_SETTINGS_PATH = /^(\/titan\/[a-z0-9._-]+\/)(?:settings\/(?:([a-z-]+)\/)?|memory\/)$/
export const POLEIS_SECTION = 'poleis'

export const sectionOf = ({ pathname }: { pathname: string }) => SETTINGS_PATH.exec(pathname)?.[1] ?? ''

export const sectionUrl = ({ section }: { section: string }) => `/settings/${section && `${section}/`}`

export const titanInPath = ({ pathname }: { pathname: string }) =>
  /^\/titan\/([^/]+)\//.exec(pathname)?.[1]

export const settingsOrigin = (): string | undefined => history.state?.settingsOrigin

export function moveOldSettingsAddress() {
  const [
    , origin,
    named = '',
  ] = TITAN_SETTINGS_PATH.exec(location.pathname) ?? []
  const section = location.pathname.endsWith('/memory/') ? POLEIS_SECTION : named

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
