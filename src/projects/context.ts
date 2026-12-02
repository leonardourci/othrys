import { memoryText, projectFile } from '#memory/files.ts'
import { projectsFor } from './read.ts'
import { matchesProject } from './identity.ts'
import type { TitanState } from '#app/model.ts'

// A worker on an attached project starts with that project's memory file.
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

  return `Memory for project ${project.name}:\n${memoryText({ file: projectFile({ project }) })}`
}
