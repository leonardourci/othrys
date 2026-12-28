import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { pageResource } from '#drawings/resources.ts'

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

export function filesBeside({
  text,
  page,
}: {
  text: string
  page: string
}): FileBeside[] {
  const root = realpathSync(dirname(page))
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
      const path = pageResource({
        root,
        from: join(
          folder,
          basename(page),
        ),
        address: name,
      })
      const stat = path && !found.has(path) ? statSync(
        path,
        { throwIfNoEntry: false },
      ) : undefined

      if (path && stat?.isFile()) {
        found.set(
          path,
          {
            path,
            size: stat.size,
            changed: stat.mtimeMs,
          },
        )

        if ([
          '.css',
          '.js',
          '.mjs',
        ].includes(extname(path).toLowerCase())) {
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
