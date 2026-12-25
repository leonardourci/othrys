import { createContext } from 'react'
import { imageType, shownImagePath, WRITTEN_IMAGE } from '#titan/images.ts'

export interface ChatPlace {
  titanId: string
  task?: string
}

export const ChatPlaceContext = createContext<ChatPlace | undefined>(undefined)

// Apart from the place, so a lost connection redraws only the pictures that miss their file.
export const ChatConnectedContext = createContext(true)

export interface Picture {
  source: string
  label: string
  route: string
}

const DOCUMENTS = 'documents/'
const TASK_FILE = /(?:^|\/)([^/]+)\/((?:documents|pictures)\/.+)$/

// The ways this home is written, such as /Users/ana/.othrys and ~/.othrys.
const homeNames = () => (document.querySelector<HTMLMetaElement>('meta[name=othrys-home]')?.content ?? '')
  .split(' ')
  .filter(Boolean)
  .map(decodeURIComponent)

function fileInHome({ path }: { path: string }): string | undefined {
  if (path.startsWith(DOCUMENTS)) {
    return path
  }

  const home = homeNames().find(name => path.startsWith(`${name}/`))

  return home && path.slice(home.length + 1)
}

const isTaskFolder = ({
  folder,
  task,
}: {
  folder: string
  task: string
}) => folder === task || folder.endsWith(`--${task.replace(
  /^task-/,
  '',
)}`)

export function pictureRoute({
  path,
  place,
}: {
  path: string
  place?: ChatPlace
}): string | undefined {
  const file = fileInHome({ path })
  const isPlain = file?.split('/').every(part => part && part !== '.' && part !== '..')

  if (!file || !isPlain || !imageType({ path: file })) {
    return undefined
  }

  if (file.startsWith(DOCUMENTS)) {
    return file
  }

  const [
    , folder,
    inTask,
  ] = TASK_FILE.exec(file) ?? []

  return place?.task && folder && isTaskFolder({
    folder,
    task: place.task,
  }) ? `tasks/${place.task}/${inTask}` : undefined
}

const fileName = ({ path }: { path: string }) => path.slice(path.lastIndexOf('/') + 1)

export function pictureAt({
  path,
  words,
  source,
  place,
}: {
  path: string
  words?: string
  source: string
  place?: ChatPlace
}): Picture | undefined {
  const route = place && pictureRoute({
    path,
    place,
  })

  return route ? {
    source,
    route,
    label: words || fileName({ path }),
  } : undefined
}

export function pictureInCode({
  code,
  place,
}: {
  code: string
  place?: ChatPlace
}): Picture | undefined {
  const path = code.trim()

  return pictureAt({
    path,
    source: code,
    place,
  })
}

// Each written picture with its place in the text; a path that is no picture of this chat stays out.
export const picturesInText = ({
  text,
  place,
}: {
  text: string
  place?: ChatPlace
}) => [...text.matchAll(WRITTEN_IMAGE)].flatMap(match => {
  const { path } = shownImagePath({ match })
  const picture = pictureAt({
    path,
    source: match[0],
    place,
  })

  return picture ? [
    {
      picture,
      from: match.index,
      to: match.index + match[0].length,
    },
  ] : []
})
