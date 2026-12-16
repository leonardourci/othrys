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

  function rejectDuplicate({ task }: { task: string }): void {
    if (found.has(task)) {
      throw new TitanError({
        message: `task id in two folders: ${task}`,
        code: 'CONFLICT',
      })
    }
  }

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
      rejectDuplicate({ task })
      found.set(
        task,
        join(
          dir,
          task,
        ),
      )
    }
  }

  if (found.size === 0) {
    indexes.delete(root)

    return
  }

  for (const titan of titanIds) {
    const dir = join(
      titans,
      titan,
      'tasks',
    )

    for (const task of folders({ dir })) {
      rejectDuplicate({ task })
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
