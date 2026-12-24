import { execFileSync } from 'node:child_process'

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
