import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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

export function saveDrawing({
  home,
  place,
  html,
}: {
  home: string
  place: DrawingPlace
  html: string
}): void {
  const folder = drawingFolder({
    home,
    ...place,
  })
  privateDir({
    dir: folder,
    durable: true,
  })
  replaceFile({
    path: join(
      folder,
      `${place.digest}.html`,
    ),
    text: html,
  })
}

export function readDrawing({
  home,
  place,
}: {
  home: string
  place: DrawingPlace
}): Buffer | undefined {
  const path = join(
    drawingFolder({
      home,
      ...place,
    }),
    `${place.digest}.html`,
  )

  return lstatSync(
    path,
    { throwIfNoEntry: false },
  )?.isFile() ? readFileSync(path) : undefined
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
