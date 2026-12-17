import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { taskIdOfFolder } from '#store/task-index.ts'

const names = ({ dir }: { dir: string }) => existsSync(dir) ? readdirSync(dir) : []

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
  const candidates = roots.flatMap(root => names({ dir: root }).flatMap(name => {
    const dir = join(
      root,
      name,
    )

    return [
      dir,
      ...names({
        dir: join(
          dir,
          'subtasks',
        ),
      }).map(child => join(
        dir,
        'subtasks',
        child,
      )),
    ]
  })).filter(path => taskIdOfFolder({ name: path.split('/').at(-1)! }) === task)
  const found = candidates.find(path => existsSync(path) && !existsSync(join(
    path,
    'moved',
  )))

  if (!found) {
    throw new Error(`no folder for task ${task} under ${home}`)
  }

  return found
}

// The folder under parent that holds task, whatever its name.
export function folderIn({
  parent,
  task,
}: {
  parent: string
  task: string
}): string {
  const name = names({ dir: parent }).find(item => taskIdOfFolder({ name: item }) === task)

  return join(
    parent,
    name ?? task,
  )
}
