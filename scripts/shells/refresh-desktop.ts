import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { replaceDesktopApp } from '#desktop/install.ts'

const installed = '/Applications/Othrys.app'

if (process.platform === 'darwin' && existsSync(installed)) {
  execFileSync(
    'pnpm',
    [
      'shell:desktop',
      process.arch,
      '--app-only',
    ],
    { stdio: 'inherit' },
  )
  const source = `shells/desktop/build/Othrys-darwin-${process.arch}/Othrys.app`
  execFileSync(
    'codesign',
    [
      '--verify',
      '--deep',
      '--strict',
      source,
    ],
    { stdio: 'inherit' },
  )
  const running = execFileSync(
    'osascript',
    [
      '-e',
      'application id "app.othrys.desktop" is running',
    ],
    { encoding: 'utf8' },
  ).trim() === 'true'
  const replaced = await replaceDesktopApp({
    bundle: source,
    installed,
  })

  if (replaced && running) {
    execFileSync(
      'open',
      [
        '-n',
        '-a',
        installed,
        '--args',
        '--othrys-relaunch',
      ],
      { stdio: 'inherit' },
    )
  }
}
