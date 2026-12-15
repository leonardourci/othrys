import { lstatSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const COMPONENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/
const indexes = new Map<string, Map<string, string>>()

function folders({ dir }: { dir: string }): string[] {
  try {
    return readdirSync(
      dir,
      { withFileTypes: true },
    ).filter(entry => entry.isDirectory() && COMPONENT.test(entry.name))
      .map(entry => entry.name)
  } catch {
    return []
  }
}

/**
 * Tasks outside `titans/<titan>/tasks` live under `projects/<project>/tasks`
 * or `titans/<titan>/ideas`. One scan per start records where each one is;
 * everything else resolves to the flat layout without touching the disk.
 */
export function indexTaskFolders({ home }: { home: string }): void {
  const root = resolve(home)
  const found = new Map<string, string>()
  const roots = [
    ...folders({
      dir: join(
        root,
        'projects',
      ),
    }).map(project => join(
      root,
      'projects',
      project,
      'tasks',
    )),
    ...folders({
      dir: join(
        root,
        'titans',
      ),
    }).map(titan => join(
      root,
      'titans',
      titan,
      'ideas',
    )),
  ]

  for (const dir of roots) {
    for (const task of folders({ dir })) {
      const path = join(
        dir,
        task,
      )

      if (!lstatSync(path).isSymbolicLink() && !found.has(task)) {
        found.set(
          task,
          path,
        )
      }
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
