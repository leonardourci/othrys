import { join, resolve } from 'node:path'

// Beside main.js in the packaged app.
export const START_PAGE = 'ui/index.html'

export function desktopProfile({
  home,
  userHome,
  standard,
}: {
  home?: string
  userHome: string
  standard: string
}) {
  if (!home || resolve(home) === resolve(
    userHome,
    '.othrys',
  )) {
    return standard
  }

  return join(
    resolve(home),
    'desktop',
  )
}
