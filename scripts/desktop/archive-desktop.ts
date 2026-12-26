import { execFileSync } from 'node:child_process'

export const APP_ID = 'app.othrys.desktop'

export function archiveDesktop({
  app,
  archive,
}: {
  app: string
  archive: string
}) {
  execFileSync(
    'codesign',
    [
      '--force',
      '--deep',
      '--sign',
      '-',
      app,
    ],
    { stdio: 'inherit' },
  )
  // Without a certificate every build is a new app to macOS, which then asks for the microphone again.
  execFileSync(
    'codesign',
    [
      '--force',
      '--sign',
      '-',
      `-r=designated => identifier "${APP_ID}"`,
      app,
    ],
    { stdio: 'inherit' },
  )
  execFileSync(
    'codesign',
    [
      '--verify',
      '--deep',
      '--strict',
      app,
    ],
    { stdio: 'inherit' },
  )
  execFileSync(
    'ditto',
    [
      '-c',
      '-k',
      '--keepParent',
      app,
      archive,
    ],
    { stdio: 'inherit' },
  )
}
