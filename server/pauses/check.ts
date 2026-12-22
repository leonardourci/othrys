import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { othrysHome } from '#store/paths.ts'
import { COMPONENT, indexTaskFolders, indexedTaskFolder } from '#store/task-index.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { mayRun, runBlocker } from './gate.ts'
import type { Pause } from './model.ts'

interface SmallState {
  id?: string
  titan?: string
  project?: string | null
  pause?: Pause | null
}

function readSmallState({ path }: { path: string }): SmallState | undefined {
  try {
    return JSON.parse(readFileSync(
      path,
      'utf8',
    )) as SmallState
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

export function checkPause({
  task,
  titan,
  project,
}: {
  task?: string
  titan?: string
  project?: string
}): {
  mayRun: boolean
  reason?: string
} {
  const home = othrysHome()
  let card: SmallState | undefined

  if (task && COMPONENT.test(task)) {
    indexTaskFolders({ home })
    const folder = indexedTaskFolder({
      home,
      task,
    })

    if (folder) {
      card = readSmallState({
        path: join(
          folder,
          'task.json',
        ),
      })
    }
  }

  const titanId = card?.titan ?? titan
  const projectName = card ? card.project ?? undefined : project
  const own = titanId && TITAN_ID.test(titanId) ? readSmallState({
    path: join(
      home,
      'titans',
      titanId,
      'titan.json',
    ),
  }) : undefined
  const column = projectName ? readSmallState({
    path: join(
      home,
      'projects',
      projectFolderName({ name: projectName }),
      'project.json',
    ),
  }) : undefined
  const state = {
    pause: own?.pause ?? undefined,
    projectPauses: projectName && column?.pause ? {
      [projectFolderName({ name: projectName })]: column.pause,
    } : {},
  }
  const target = {
    id: task ?? '',
    project: projectName ?? undefined,
    pause: card?.pause ?? undefined,
  }
  const allowed = mayRun({
    state,
    card: target,
  })

  return allowed ? { mayRun: true } : {
    mayRun: false,
    reason: runBlocker({
      state,
      card: target,
    })?.reason,
  }
}

export function runPauseCheck({ args }: { args: string[] }) {
  const { values } = parseArgs({
    args,
    options: {
      task: { type: 'string' },
      titan: { type: 'string' },
      project: { type: 'string' },
      check: { type: 'boolean' },
      json: { type: 'boolean' },
      actor: { type: 'string' },
    },
  })

  return checkPause({
    task: values.task,
    titan: values.titan ?? process.env.OTHRYS_TITAN ?? 'default',
    project: values.project,
  })
}
