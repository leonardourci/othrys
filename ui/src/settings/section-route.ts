const LAST_SECTION = 'othrys:settings-section'

export const SETTINGS_PATH = /^\/titan\/[a-z0-9._-]+\/settings\/(?:([a-z-]+)\/)?$/

export const sectionOf = ({ pathname }: { pathname: string }) => SETTINGS_PATH.exec(pathname)?.[1] ?? ''

export const sectionUrl = ({
  titanId,
  section,
}: {
  titanId: string
  section: string
}) => `/titan/${encodeURIComponent(titanId)}/settings/${section && `${section}/`}`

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
