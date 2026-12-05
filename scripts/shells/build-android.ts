import { execFileSync } from 'node:child_process'
import { buildShellUi } from './build-ui.ts'
import { resolve } from 'node:path'

await buildShellUi()
execFileSync(
  'pnpm',
  [
    'exec',
    'cap',
    'sync',
    'android',
  ],
  {
    cwd: 'shells/mobile',
    stdio: 'inherit',
  },
)
execFileSync(
  resolve('shells/mobile/android/gradlew'),
  ['assembleDebug'],
  {
    cwd: 'shells/mobile/android',
    stdio: 'inherit',
  },
)
console.log('shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk')
