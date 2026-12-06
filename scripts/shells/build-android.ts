import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { buildVersion } from '#cli/version.ts'
import { androidVersionCode } from './android-version.ts'
import { buildShellUi } from './build-ui.ts'
import { resolve } from 'node:path'

const keystore = process.env.OTHRYS_ANDROID_KEYSTORE ?? resolve(
  homedir(),
  '.android/debug.keystore',
)

if (!existsSync(keystore)) {
  throw new Error('Android signing key is missing. Restore the original keystore before building.')
}

const version = buildVersion({ root: process.cwd() })
const versionCode = androidVersionCode({ label: version.label })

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
  [
    'assembleDebug',
    `-PothrysVersionCode=${versionCode}`,
    `-PothrysVersionName=${version.label.slice(1)}`,
  ],
  {
    cwd: 'shells/mobile/android',
    stdio: 'inherit',
  },
)
console.log('shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk')
