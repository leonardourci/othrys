import { execFileSync } from 'node:child_process'

export const APP_ID = 'app.othrys.desktop'

function signWithStableRequirement({ app }: { app: string }) {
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
}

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
  signWithStableRequirement({ app })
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
