import { requiredChecks } from '#github/merge-evidence.ts'
import { readSettingsFile, type ProjectSettings } from '#settings/file.ts'
import { loadTitan, titanExists } from '#store/store.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import type { DeslopOverview, DeslopProject } from './model.ts'
import { newestVersion, olderThan, projectVersion } from './releases.ts'
import { usesDeslop } from './uses-deslop.ts'

const CHECK = 'deslop'

export const changeTaskKey = ({ project }: { project: string }) => `deslop-change:${project}:`

export function changeTask({
  project,
  titans,
}: {
  project: string
  titans: string[]
}): DeslopProject['task'] {
  const prefix = changeTaskKey({ project })

  for (const titan of titans.filter(titanId => titanExists({ titanId }))) {
    const card = Object.values(loadTitan({ titanId: titan }).state.cards).find(card =>
      card.key.startsWith(prefix) && liveTask({ card }) && !taskDone({ card }))

    if (card) {
      return {
        titan,
        id: card.id,
        title: card.title,
      }
    }
  }

  return undefined
}

async function projectRow({
  name,
  project,
  repo,
  newest,
}: {
  name: string
  project: ProjectSettings
  repo: string
  newest?: string
}): Promise<DeslopProject> {
  const uses = usesDeslop({
    project: {
      path: repo,
      github: project.github,
    },
  })
  const version = uses ? projectVersion({ path: repo }) : undefined
  const on = project.deslop !== false
  const outdated = version !== undefined && newest !== undefined && olderThan({
    version,
    newest,
  })
  const askedRepositories = uses && !on ? project.github ?? [] : []
  const required = await Promise.all(askedRepositories.map(repo => requiredChecks({ repo })))

  return {
    name,
    titans: project.titans,
    uses,
    on,
    version,
    update: outdated ? newest : undefined,
    required: required.flat().includes(CHECK),
    task: changeTask({
      project: name,
      titans: project.titans,
    }),
  }
}

export async function deslopOverview(): Promise<DeslopOverview> {
  const { document } = readSettingsFile()
  const newest = await newestVersion()
  const attached = Object.entries(document.projects).filter(([
    , { titans },
  ]) => titans.length > 0)

  return {
    newest,
    projects: (await Promise.all(attached.map(([
      name,
      project,
    ]) => project.repo ? projectRow({
      name,
      project,
      repo: project.repo,
      newest,
    }) : undefined))).filter(row => row !== undefined),
    titans: Object.entries(document.titans).map(([
      id,
      { deslop },
    ]) => ({
      id,
      on: deslop !== false,
    })),
  }
}
