import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { taskIdOfFolder } from '#store/task-index.ts'

const names = ({ dir }: { dir: string }) => existsSync(dir) ? readdirSync(dir) : []
const pathsIn = ({ dir }: { dir: string }) => names({ dir }).map(name => join(
  dir,
  name,
))

export function scratchHome(): string {
  const home = process.env.OTHRYS_HOME

  if (!home) {
    throw new Error('A scratch OTHRYS_HOME is required')
  }

  return home
}

export function taskFolder({
  home = scratchHome(),
  task,
}: {
  home?: string
  task: string
}): string {
  const roots = [
    ...names({
      dir: join(
        home,
        'projects',
      ),
    }).map(project => join(
      home,
      'projects',
      project,
      'tasks',
    )),
    ...names({
      dir: join(
        home,
        'titans',
      ),
    }).map(titan => join(
      home,
      'titans',
      titan,
      'ideas',
    )),
  ]
  const folders = roots.flatMap(root => pathsIn({ dir: root }))
  const subtaskFolders = folders.flatMap(dir => pathsIn({
    dir: join(
      dir,
      'subtasks',
    ),
  }))
  const candidates = [
    ...folders,
    ...subtaskFolders,
  ].filter(path => taskIdOfFolder({ name: basename(path) }) === task)
  const found = candidates.find(path => existsSync(path) && !existsSync(join(
    path,
    'moved',
  )))

  if (!found) {
    throw new Error(`no folder for task ${task} under ${home}`)
  }

  return found
}

export const taskStateText = ({ task }: { task: string }) => readFileSync(
  join(
    taskFolder({ task }),
    'state.md',
  ),
  'utf8',
)
