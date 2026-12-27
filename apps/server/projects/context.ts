import { memoryText, projectFile } from '#memory/files.ts'
import { projectsFor } from './read.ts'
import { matchesProject } from './identity.ts'
import type { TitanState } from '#store/model.ts'

const GITHUB_HINT = 'Run `othrys github` to see what is open before you file an issue or start on one: it lists the open issues and pull requests of this project.'

export function projectWorkerContext({
  state,
  project: ref,
}: {
  state: TitanState
  project?: string
}): string {
  const project = projectsFor({ state }).find(project => !project.detached && matchesProject({
    project,
    ref,
  }))

  if (!project) {
    return ''
  }

  const memory = `Memory for project ${project.name}:\n${memoryText({ file: projectFile({ project }) })}`

  return project.github?.length ? `${GITHUB_HINT}\n\n${memory}` : memory
}
