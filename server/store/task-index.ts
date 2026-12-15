import { lstatSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { TitanError } from './errors.ts'
import { TITAN_ID } from '#titan/identity.ts'

export const COMPONENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/
const indexes = new Map<string, Map<string, string>>()

function folders({
  dir,
  rule = COMPONENT,
}: {
  dir: string
  rule?: RegExp
}): string[] {
  const directory = lstatSync(
    dir,
    { throwIfNoEntry: false },
  )

  if (!directory?.isDirectory()) {
    return []
  }

  return readdirSync(
    dir,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory() && rule.test(entry.name))
    .map(entry => entry.name)
}

export function indexTaskFolders({ home }: { home: string }): void {
  const root = resolve(home)
  const found = new Map<string, string>()
  const projects = join(
    root,
    'projects',
  )
  const titans = join(
    root,
    'titans',
  )
  const titanIds = folders({
    dir: titans,
    rule: TITAN_ID,
  })
  const roots = [
    ...folders({ dir: projects }).map(project => join(
      projects,
      project,
      'tasks',
    )),
    ...titanIds.map(titan => join(
      titans,
      titan,
      'ideas',
    )),
  ]

  for (const dir of roots) {
    for (const task of folders({ dir })) {
      const flat = titanIds.some(titan => lstatSync(
        join(
          titans,
          titan,
          'tasks',
          task,
        ),
        { throwIfNoEntry: false },
      ))

      if (found.has(task) || flat) {
        throw new TitanError({
          message: `task id in two folders: ${task}`,
          code: 'CONFLICT',
        })
      }

      found.set(
        task,
        join(
          dir,
          task,
        ),
      )
    }
  }

  indexes.set(
    root,
    found,
  )
}

export const indexedTaskFolder = ({
  home,
  task,
}: {
  home: string
  task: string
}): string | undefined => indexes.get(resolve(home))?.get(task)
