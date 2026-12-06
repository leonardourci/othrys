import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildVersion } from '#cli/version.ts'
import { othrysHome } from '#store/paths.ts'
import { androidVersionCode } from './android-version.ts'

execFileSync(
  'pnpm',
  ['shell:android'],
  { stdio: 'inherit' },
)
const folder = join(
  othrysHome(),
  'android-update',
)
const version = buildVersion({ root: process.cwd() })
const versionCode = androidVersionCode({ label: version.label })
const source = 'shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk'
const sha256 = createHash('sha256').update(readFileSync(source))
  .digest('hex')
mkdirSync(
  folder,
  { recursive: true },
)
copyFileSync(
  source,
  join(
    folder,
    `${versionCode}.apk.next`,
  ),
)
renameSync(
  join(
    folder,
    `${versionCode}.apk.next`,
  ),
  join(
    folder,
    `${versionCode}.apk`,
  ),
)
writeFileSync(
  join(
    folder,
    'latest.json.next',
  ),
  JSON.stringify({
    versionCode,
    versionName: version.label.slice(1),
    sha256,
    apk: `${versionCode}.apk`,
  }),
)
renameSync(
  join(
    folder,
    'latest.json.next',
  ),
  join(
    folder,
    'latest.json',
  ),
)
