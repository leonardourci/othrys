import { TitanError } from '#store/errors.ts'
import { gzipSync, gunzipSync } from 'node:zlib'
import type { Card } from '#tasks/model.ts'
import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { taskFiles } from '#store/file-home.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { keyFor, opensWith } from './key.ts'

const PLACE = /^\/drawings\/([\w-]+)\/([\w-]+)\/([\da-f]+)\.html$/

export interface DrawingPlace {
  titan: string
  task: string
  name: string
  digest: string
}

const drawingFolder = ({
  home,
  titan,
  task,
  name,
}: Omit<DrawingPlace, 'digest'> & { home: string }) => join(
  taskFiles({
    home,
    titan,
    task,
  }),
  'drawings',
  name,
)

export const drawingFile = ({
  home,
  place,
}: {
  home: string
  place: DrawingPlace
}) => join(
  drawingFolder({
    home,
    ...place,
  }),
  `${place.digest}.html`,
)

export function saveDrawing({
  home,
  place,
  html,
}: {
  home: string
  place: DrawingPlace
  html: string
}): void {
  const path = drawingFile({
    home,
    place,
  })
  privateDir({
    dir: dirname(path),
    durable: true,
  })
  replaceFile({
    path: `${path}.gz`,
    text: gzipSync(html),
  })
}

export function storedDrawingFile({
  home,
  place,
}: {
  home: string
  place: DrawingPlace
}): string | undefined {
  const plain = drawingFile({
    home,
    place,
  })
  const compressed = `${plain}.gz`

  if (lstatSync(
    compressed,
    { throwIfNoEntry: false },
  )?.isFile()) {
    return compressed
  }

  return lstatSync(
    plain,
    { throwIfNoEntry: false },
  )?.isFile() ? plain : undefined
}

export function readDrawing({
  home,
  place,
}: {
  home: string
  place: DrawingPlace
}): Buffer | undefined {
  const path = storedDrawingFile({
    home,
    place,
  })

  if (!path) {
    return undefined
  }

  const page = readFileSync(path)

  return path.endsWith('.gz') ? gunzipSync(page) : page
}

export function drawingPlace({
  titan,
  path,
}: {
  titan: string
  path: string
}): DrawingPlace | undefined {
  const [
    , task,
    name,
    digest,
  ] = PLACE.exec(path) ?? []

  return task && name && digest ? {
    titan,
    task,
    name,
    digest,
  } : undefined
}

const opensOne = ({
  titan,
  task,
  name,
  digest,
}: DrawingPlace) => [
  titan,
  task,
  name,
  digest,
]

export const drawingAddress = ({
  token,
  place,
}: {
  token: string
  place: DrawingPlace
}) => `/titan/${place.titan}/drawings/${place.task}/${place.name}/${place.digest}.html?key=${keyFor({
  token,
  opens: opensOne(place),
})}`

export const opensDrawing = ({
  token,
  place,
  key,
}: {
  token: string
  place: DrawingPlace
  key: string | null
}): boolean => opensWith({
  token,
  opens: opensOne(place),
  key,
})

export function pruneDrawingFiles({
  home,
  titan,
  card,
}: {
  home: string
  titan: string
  card: Card
}): void {
  const obsoleteFiles: string[] = []

  for (const drawing of card.drawings ?? []) {
    const latest = drawing.versions.at(-1)

    if (!latest) {
      continue
    }

    const place = {
      titan,
      task: card.id,
      name: drawing.name,
      digest: latest.digest,
    }
    const html = readDrawing({
      home,
      place,
    })

    if (!html) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: 'The newest drawing is missing; older versions stay',
      })
    }

    saveDrawing({
      home,
      place,
      html: html.toString('utf8'),
    })
    const verified = readDrawing({
      home,
      place,
    })

    if (!verified?.equals(html)) {
      throw new TitanError({
        code: 'WRITE_FAILED',
        message: 'The newest drawing could not be verified; older versions stay',
      })
    }

    const folder = drawingFolder({
      home,
      ...place,
    })
    const oldDigests = new Set(drawing.versions.slice(
      0,
      -1,
    ).map(version => version.digest))
    oldDigests.delete(latest.digest)
    const obsolete = [
      `${latest.digest}.html`,
      ...[...oldDigests].flatMap(digest => [
        `${digest}.html`,
        `${digest}.html.gz`,
      ]),
    ]

    obsoleteFiles.push(...obsolete.map(file => join(
      folder,
      file,
    )))
  }

  for (const path of obsoleteFiles) {
    if (lstatSync(
      path,
      { throwIfNoEntry: false },
    )?.isFile()) {
      unlinkSync(path)
    }
  }
}
