import { createContext } from 'react'

export interface ChatPlace {
  titanId: string
  task?: string
}

// Apart from the place, so a lost connection redraws only what waits for a file.
export const ChatConnectedContext = createContext(true)
// An agent may write a path a moment before its file is there, so the page looks once more.
export const SECOND_LOOK_MS = 4000

export const ChatPlaceContext = createContext<ChatPlace | undefined>(undefined)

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

// Where the server serves a written path from: the home's documents, or a folder of the chat's own task.
export function homeRoute({
  path,
  place,
}: {
  path: string
  place?: ChatPlace
}): string | undefined {
  const file = fileInHome({ path })
  const isPlain = file?.split('/').every(part => part && part !== '.' && part !== '..')

  if (!file || !isPlain) {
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
