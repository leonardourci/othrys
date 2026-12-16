import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const names = ({ dir }: { dir: string }) => existsSync(dir) ? readdirSync(dir) : []

export function taskFolder({
  home,
  task,
}: {
  home: string
  task: string
}): string {
  const candidates = [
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
      task,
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
      task,
    )),
  ]
  const found = candidates.find(path => existsSync(path) && !existsSync(join(
    path,
    'moved',
  )))

  if (!found) {
    throw new Error(`no folder for task ${task} under ${home}`)
  }

  return found
}
