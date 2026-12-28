import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { buildVersion, releaseLine, RELEASE_TAG } from '#cli/version.ts'
import { missingForAndroid } from './android-tools.ts'
import { androidVersionCode } from './android-version.ts'
import { buildShellUi } from '#shell-scripts/build-ui.ts'
import { publishAndroidUpdate } from './refresh-android.ts'
import { resolve } from 'node:path'
import { copyFileSync } from 'node:fs'

const flags = process.argv.slice(2)
const trial = flags.includes('--trial')
let trialServer = process.env.OTHRYS_ANDROID_TRIAL_SERVER || ''

if (flags.some(flag => ![
  '--tests',
  '--publish',
  '--trial',
].includes(flag)) || (trial && flags.includes('--publish')) || (trialServer && !trial)) {
  console.error('Usage: pnpm shell:android [--tests] [--trial | --publish]')
  process.exit(2)
}

if (trialServer) {
  try {
    const address = new URL(trialServer)

    if (address.protocol !== 'https:' || address.origin === 'https://localhost' || address.username || address.password || address.search || address.hash) {
      throw new Error('Invalid trial address')
    }

    trialServer = address.href
  } catch {
    console.error('OTHRYS_ANDROID_TRIAL_SERVER must be an HTTPS address without credentials, query or fragment')
    process.exit(2)
  }
}

const keystore = resolve(
  process.env.OTHRYS_ANDROID_KEYSTORE || resolve(
    homedir(),
    '.android/debug.keystore',
  ),
)

const missing = missingForAndroid({ keystore })

if (missing) {
  console.error(missing)
  process.exit(1)
}

const version = await buildVersion({ root: process.cwd() })
const release = RELEASE_TAG.exec(version.label)
const versionCode = androidVersionCode(release ? {
  major: Number(release[1]),
  minor: Number(release[2]),
  patch: Number(release[3]),
} : await releaseLine({
  root: process.cwd(),
  commit: version.commit ?? 'HEAD',
}))
const versionName = release ? version.label.slice(1) : version.label
const apk = 'apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk'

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
    cwd: 'apps/mobile',
    stdio: 'inherit',
  },
)
execFileSync(
  resolve('apps/mobile/android/gradlew'),
  [
    'assembleDebug',
    ...(process.argv.includes('--tests') ? [':app:assembleDebugAndroidTest'] : []),
    `-PothrysVersionCode=${versionCode}`,
    `-PothrysVersionName=${versionName}`,
    `-PothrysNotificationTrial=${trial}`,
    `-PothrysTrialServer=${trialServer}`,
  ],
  {
    cwd: 'apps/mobile/android',
    stdio: 'inherit',
    env: {
      ...process.env,
      OTHRYS_ANDROID_KEYSTORE: keystore,
    },
  },
)

if (process.argv.includes('--publish')) {
  publishAndroidUpdate({
    source: apk,
    versionCode,
    versionName,
  })
}

if (trial) {
  const trialApk = 'apps/mobile/android/app/build/outputs/apk/debug/othrys-notifications-trial.apk'
  copyFileSync(
    apk,
    trialApk,
  )
  console.log(trialApk)
} else {
  console.log(apk)
}
