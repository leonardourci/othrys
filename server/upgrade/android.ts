import { createReadStream, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerResponse } from 'node:http'
import { othrysHome } from '#store/paths.ts'

interface AndroidUpdate {
  versionCode: number
  versionName: string
  sha256: string
  apk: string
}

export function serveAndroidUpdate({
  path,
  res,
  head,
}: {
  path: string
  res: ServerResponse
  head: boolean
}) {
  const folder = join(
    othrysHome(),
    'android-update',
  )
  const manifest = readUpdate({ folder })

  if (!manifest) {
    res.writeHead(404).end()

    return
  }

  if (path === '/android-update') {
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

  if (path !== `/android-update/${manifest.apk}`) {
    res.writeHead(404).end()

    return
  }

  const stream = createReadStream(join(
    folder,
    manifest.apk,
  ))
  stream.once(
    'error',
    () => {
      if (!res.headersSent) {
        res.writeHead(404)
      }

      res.end()
    },
  )
  stream.once(
    'open',
    () => {
      res.writeHead(
        200,
        {
          'content-type': 'application/vnd.android.package-archive',
          'cache-control': 'no-store',
        },
      )

      if (head) {
        stream.destroy()
        res.end()
      } else {
        stream.pipe(res)
      }
    },
  )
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
    || typeof manifest.versionName !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256)
    || manifest.apk !== `${manifest.versionCode}.apk`) {
    return undefined
  }

  return manifest
}
