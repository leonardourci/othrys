import { readFileSync, statSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { within } from '#store/paths.ts'

const DATA_ADDRESS = /data:[^"')\s>]+/g
const LONGEST_NAME = 200
const NAMED_FILE = new RegExp(
  `[^"'\`()\\s,;<>=]{1,${LONGEST_NAME}}?\\.(?:css|m?js|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mp3|ogg|wav|json)(?![\\w-])`,
  'gi',
)

export interface FileBeside {
  path: string
  size: number
  changed: number
}

function decoded({ name }: { name: string }): string {
  try {
    return decodeURIComponent(name)
  } catch (error) {
    if (error instanceof URIError) {
      return name
    }

    throw error
  }
}

export function filesBeside({
  text,
  page,
}: {
  text: string
  page: string
}): FileBeside[] {
  const root = dirname(page)
  const found = new Map<string, FileBeside>()

  const collect = ({
    text,
    folder,
  }: {
    text: string
    folder: string
  }) => {
    const names = new Set(text.replaceAll(
      DATA_ADDRESS,
      '',
    ).match(NAMED_FILE))

    for (const name of names) {
      const path = resolve(
        folder,
        decoded({ name }),
      )
      const isUnseenInsideFolder = !found.has(path) && within({
        root,
        path,
      })
      const stat = isUnseenInsideFolder ? statSync(
        path,
        { throwIfNoEntry: false },
      ) : undefined

      if (stat?.isFile()) {
        found.set(
          path,
          {
            path,
            size: stat.size,
            changed: stat.mtimeMs,
          },
        )

        if (extname(path) === '.css') {
          collect({
            text: readFileSync(
              path,
              'utf8',
            ),
            folder: dirname(path),
          })
        }
      }
    }
  }

  collect({
    text,
    folder: root,
  })

  return [...found.values()]
}
