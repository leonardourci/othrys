import { dirname, join, resolve } from 'node:path'
import { titanFiles, taskFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import { ideasDir } from '#store/task-index.ts'
import { STATE_FILE } from '#tasks/state-file.ts'

export function recordFiles({
  titanId,
  task,
}: {
  titanId: string
  task?: string
}): {
  titan: string
  state: string
  task: string
  worker: string
} {
  const home = othrysHome()
  const dir = titanFiles({
    home,
    titan: titanId,
  })
  const records = task ? taskFiles({
    home,
    titan: titanId,
    task,
  }) : resolve(
    home,
    'projects',
    '<project>',
    'tasks',
    '<task>',
  )

  return {
    titan: join(
      dir,
      'titan.log',
    ),
    state: join(
      records,
      STATE_FILE,
    ),
    task: join(
      records,
      'task.log',
    ),
    worker: join(
      records,
      'worker.log',
    ),
  }
}

export function recordContext({
  titanId,
  task,
}: Parameters<typeof recordFiles>[0]): string {
  const files = recordFiles({
    titanId,
    task,
  })
  const brief = join(
    dirname(files.state),
    'brief.md',
  )
  const assignment = task ? ` Then read ${JSON.stringify(brief)} for your assignment; state.md is the progress summary.` : ''

  const noProject = task ? '' : ` A task with no project lives under ${JSON.stringify(join(
    ideasDir({ home: othrysHome() }),
    '<task>',
  ))} instead.`
  const history = task ? 'The relevant' : `${JSON.stringify(files.titan)} and the relevant`

  return `A task's current state is in ${JSON.stringify(files.state)}; read it first.${assignment}${noProject} ${history} ${JSON.stringify(files.task)} and ${JSON.stringify(files.worker)} hold the history: read them directly, with tail or grep when they are large. Keep record IDs with their file scope; line numbers belong only to that file. Follow recorded transcript paths for full agent replies. Do not edit server-owned records.`
}
