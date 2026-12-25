import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical, othrysHome } from '#store/paths.ts'
import { projectTasksDir, SUBTASKS_FOLDER } from '#store/task-index.ts'
import { readSettingsFile } from '#settings/file.ts'
import { titanProjects } from '#settings/overlay.ts'
import { folderColumns } from '#projects/read.ts'
import { TASK_JSON, type TaskJson } from '#tasks/task-json.ts'
import { recordContext } from '#titan/file-context.ts'
import { describeRepoState, readRepoState } from '#github/repo-state-file.ts'

const CONTEXT_TASKS = 5
const titanId = process.argv[2] ?? 'default'
const folder = canonical({ path: process.cwd() })
const projects = titanProjects({
  document: readSettingsFile().document,
  titanId,
})
const columns = folder ? folderColumns({
  state: { projects },
  folder,
}) : []
const column = columns.length === 1 ? columns[0] : undefined
const project = projects.find(project => project.name === column)

const taskFolders = ({ dir }: { dir: string }): string[] => existsSync(dir)
  ? readdirSync(dir).flatMap(name => [
    join(
      dir,
      name,
    ),
    ...taskFolders({
      dir: join(
        dir,
        name,
        SUBTASKS_FOLDER,
      ),
    }),
  ])
  : []

function readTask({ dir }: { dir: string }): TaskJson | undefined {
  try {
    return JSON.parse(readFileSync(
      join(
        dir,
        TASK_JSON,
      ),
      'utf8',
    )) as TaskJson
  } catch {
    return undefined
  }
}

// The session waits for this summary, so it reads each task's small file and never the logs, which grow without end.
if (project) {
  const open = taskFolders({
    dir: projectTasksDir({
      home: othrysHome(),
      project: project.name,
    }),
  }).flatMap(dir => readTask({ dir }) ?? [])
    .filter(task => task.titan === titanId && task.project === project.name
      && !task.outcome && !task.hidden)
    .sort((
      a,
      b,
    ) => (a.rank ?? 0) - (b.rank ?? 0))

  console.log([
    `Othrys Titan ${titanId}, project ${project.name}: ${open.length} open tasks.`,
    ...open.slice(
      0,
      CONTEXT_TASKS,
    ).map(task => `${task.id}: ${task.title} (${task.status ?? 'not started'})`),
    ...(project.github ?? []).flatMap(repository => {
      const github = readRepoState({
        titanId,
        repository: repository.toLowerCase(),
      })

      return github ? [
        describeRepoState({
          repository,
          state: github,
        }),
      ] : []
    }),
    recordContext({ titanId }),
  ].join('\n'))
}
