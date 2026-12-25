import { createHmac, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { taskFiles } from '#store/file-home.ts'
import { privateDir, replaceFile } from '#store/storage.ts'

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
    path,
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
  const path = drawingFile({
    home,
    place,
  })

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

// KEEP: the page runs its own scripts and can read its address, so the address opens this version only and never holds the token.
const keyOf = ({
  token,
  place,
}: {
  token: string
  place: DrawingPlace
}) => createHmac(
  'sha256',
  token,
).update(JSON.stringify([
  place.titan,
  place.task,
  place.name,
  place.digest,
]))
  .digest('base64url')

export const drawingAddress = ({
  token,
  place,
}: {
  token: string
  place: DrawingPlace
}) => `/titan/${place.titan}/drawings/${place.task}/${place.name}/${place.digest}.html?key=${keyOf({
  token,
  place,
})}`

export function opensDrawing({
  token,
  place,
  key,
}: {
  token: string
  place: DrawingPlace
  key: string | null
}): boolean {
  const expected = Buffer.from(keyOf({
    token,
    place,
  }))
  const given = Buffer.from(key ?? '')

  return given.length === expected.length && timingSafeEqual(
    given,
    expected,
  )
}
