import { lstatSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
  const roots = [
    ...folders({ dir: projects }).map(project => join(
      projects,
      project,
      'tasks',
    )),
    ...folders({
      dir: titans,
      rule: TITAN_ID,
    }).map(titan => join(
      titans,
      titan,
      'ideas',
    )),
  ]

  for (const dir of roots) {
    for (const task of folders({ dir })) {
      if (found.has(task)) {
        continue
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
