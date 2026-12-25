import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const JAVA_VERSION = 21
const JAVA_TIMEOUT_MS = 30_000
const SDK_SETTINGS = 'apps/mobile/android/local.properties'

function missingJava(): string | undefined {
  const home = process.env.JAVA_HOME
  const java = home ? join(
    home,
    'bin/java',
  ) : 'java'
  const { stderr } = spawnSync(
    java,
    ['-version'],
    {
      encoding: 'utf8',
      timeout: JAVA_TIMEOUT_MS,
    },
  )
  const version = /version "(\d+)/.exec(stderr ?? '')?.[1]

  if (Number(version) >= JAVA_VERSION) {
    return undefined
  }

  const found = version ? `${java} is version ${version}` : `${java} does not run`

  return `The phone app needs Java ${JAVA_VERSION}, but ${found}. Set JAVA_HOME to a JDK ${JAVA_VERSION}.`
}

function missingSdk(): string | undefined {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT

  if (existsSync(SDK_SETTINGS) || (sdk && existsSync(sdk))) {
    return undefined
  }

  return `The Android SDK was not found. Set ANDROID_HOME, or put sdk.dir in ${SDK_SETTINGS}.`
}

function missingKey({ keystore }: { keystore: string }): string | undefined {
  return existsSync(keystore) ? undefined : 'Android signing key is missing. Restore the original keystore before building.'
}

export const missingForAndroid = ({ keystore }: { keystore: string }) =>
  missingKey({ keystore }) ?? missingSdk() ?? missingJava()
