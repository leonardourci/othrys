const LAST_SECTION = 'othrys:settings-section'

export const DEFAULT_SECTION = 'titans'

export const SETTINGS_PATH = /\/settings\/(?:([a-z-]+)\/)?$/

export const sectionOf = ({ pathname }: { pathname: string }) => SETTINGS_PATH.exec(pathname)?.[1] ?? ''

export const sectionUrl = ({
  titanId,
  section,
}: {
  titanId: string
  section: string
}) => `/titan/${encodeURIComponent(titanId)}/settings/${section && `${section}/`}`

export function lastSection() {
  try {
    return localStorage.getItem(LAST_SECTION) ?? DEFAULT_SECTION
  } catch {
    return DEFAULT_SECTION
  }
}

export function rememberSection({ section }: { section: string }) {
  try {
    localStorage.setItem(
      LAST_SECTION,
      section,
    )
  } catch { /* Blocked storage only forgets the last section. */ }
}
