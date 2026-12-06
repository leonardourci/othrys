import { readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import type { ServerResponse } from 'node:http'
import { othrysHome } from '#store/paths.ts'

interface AndroidUpdate {
  versionCode: number
  versionName: string
  sha256: string
  apk: string
}

const apkFilename = /^[1-9]\d{0,9}-[a-f0-9]{64}\.apk$/

export const androidUpdateFolder = () => join(
  othrysHome(),
  'android-update',
)

export const androidUpdateFilename = ({
  versionCode,
  sha256,
}: Pick<AndroidUpdate, 'versionCode' | 'sha256'>) =>
  `${versionCode}-${sha256}.apk`

export async function serveAndroidUpdate({
  path,
  res,
  head,
}: {
  path: string
  res: ServerResponse
  head: boolean
}) {
  const folder = androidUpdateFolder()

  if (path === '/android-update') {
    const manifest = readUpdate({ folder })

    if (!manifest) {
      res.writeHead(
        404,
        { 'cache-control': 'no-store' },
      ).end()

      return
    }

    res.writeHead(
      200,
      {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
    )
      .end(head ? undefined : JSON.stringify(manifest))

    return
  }

  const apk = path.slice('/android-update/'.length)

  if (!apkFilename.test(apk)) {
    res.writeHead(404).end()

    return
  }

  let file

  try {
    file = await open(
      join(
        folder,
        apk,
      ),
      'r',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    res.writeHead(
      404,
      { 'cache-control': 'no-store' },
    ).end()

    return
  }

  try {
    const { size } = await file.stat()
    res.writeHead(
      200,
      {
        'content-type': 'application/vnd.android.package-archive',
        'content-length': size,
        'cache-control': 'no-store',
      },
    )

    if (head) {
      res.end()
    } else {
      await pipeline(
        file.createReadStream(),
        res,
      )
    }
  } finally {
    await file.close()
  }
}

function readUpdate({ folder }: { folder: string }): AndroidUpdate | undefined {
  let saved: unknown

  try {
    saved = JSON.parse(readFileSync(
      join(
        folder,
        'latest.json',
      ),
      'utf8',
    ))
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return undefined
  }

  if (!saved || typeof saved !== 'object') {
    return undefined
  }

  const manifest = saved as AndroidUpdate

  if (!Number.isSafeInteger(manifest.versionCode) || manifest.versionCode < 1
    || typeof manifest.versionName !== 'string' || typeof manifest.sha256 !== 'string'
    || typeof manifest.apk !== 'string' || !apkFilename.test(manifest.apk)
    || manifest.apk !== androidUpdateFilename(manifest)) {
    return undefined
  }

  const {
    versionCode,
    versionName,
    sha256,
    apk,
  } = manifest

  return {
    versionCode,
    versionName,
    sha256,
    apk,
  }
}
