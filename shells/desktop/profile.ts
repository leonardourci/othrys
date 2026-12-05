import { join, resolve } from 'node:path'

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
