import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { androidUpdateFolder, androidUpdateFilename } from '#upgrade/android.ts'

export function publishAndroidUpdate({
  source,
  versionCode,
  versionName,
}: {
  source: string
  versionCode: number
  versionName: string
}) {
  const bytes = readFileSync(source)
  const sha256 = createHash('sha256').update(bytes)
    .digest('hex')
  const apk = androidUpdateFilename({
    versionCode,
    sha256,
  })
  const folder = androidUpdateFolder()
  mkdirSync(
    folder,
    { recursive: true },
  )
  const staging = mkdtempSync(join(
    folder,
    '.publish-',
  ))

  try {
    const stagedApk = join(
      staging,
      apk,
    )
    const stagedManifest = join(
      staging,
      'latest.json',
    )
    writeFileSync(
      stagedApk,
      bytes,
    )
    writeFileSync(
      stagedManifest,
      JSON.stringify({
        versionCode,
        versionName,
        sha256,
        apk,
      }),
    )
    renameSync(
      stagedApk,
      join(
        folder,
        apk,
      ),
    )
    renameSync(
      stagedManifest,
      join(
        folder,
        'latest.json',
      ),
    )
  } finally {
    rmSync(
      staging,
      {
        recursive: true,
        force: true,
      },
    )
  }
}
