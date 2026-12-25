import type { SettingsDocument } from '#settings/file.ts'
import { shortHome } from '#store/paths.ts'
import { poleisOfProject } from './rule.ts'

export interface PageProject {
  folder?: string
  poleis: string[]
  byItself: boolean
}

const projectsOfDocument = new WeakMap<SettingsDocument, Record<string, PageProject>>()

export function pageProjects({
  document,
}: {
  document: SettingsDocument
}): Record<string, PageProject> {
  const cached = projectsOfDocument.get(document)

  if (cached) {
    return cached
  }

  const projects = Object.fromEntries(Object.entries(document.projects).map(([
    name,
    project,
  ]) => {
    const poleis = poleisOfProject({
      document,
      project,
    })
    const [polisWithoutList] = poleisOfProject({
      document,
      project: {
        ...project,
        poleis: undefined,
      },
    })

    return [
      name,
      {
        folder: project.repo && shortHome({ path: project.repo }),
        poleis,
        byItself: poleis.length === 1 && poleis[0] === polisWithoutList,
      },
    ]
  }))
  projectsOfDocument.set(
    document,
    projects,
  )

  return projects
}
