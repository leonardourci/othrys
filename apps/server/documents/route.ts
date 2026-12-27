const DOCUMENTS = 'documents/'
const TASK_FILE = /(?:^|\/)([^/]+)\/((?:documents|pictures)\/.+)$/
const DOCUMENT = /^(?:tasks\/[^/]+\/)?documents\/.+\.(?:md|html)$/

export const isDocument = ({ file }: { file: string }): boolean => DOCUMENT.test(file)

function fileInHome({
  path,
  homes,
}: {
  path: string
  homes: string[]
}): string | undefined {
  if (path.startsWith(DOCUMENTS)) {
    return path
  }

  const home = homes.find(name => path.startsWith(`${name}/`))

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

export function homeRoute({
  path,
  task,
  homes,
}: {
  path: string
  task?: string
  homes: string[]
}): string | undefined {
  const file = fileInHome({
    path,
    homes,
  })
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

  return task && folder && isTaskFolder({
    folder,
    task,
  }) ? `tasks/${task}/${inTask}` : undefined
}
