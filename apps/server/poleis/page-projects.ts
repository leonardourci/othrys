import type { SettingsDocument } from '#settings/file.ts'
import { poleisOfProject } from './rule.ts'

export interface PageProject {
  poleis: string[]
  byItself: boolean
}

const known = new WeakMap<SettingsDocument, Record<string, PageProject>>()

export function pageProjects({
  document,
}: {
  document: SettingsDocument
}): Record<string, PageProject> {
  const kept = known.get(document)

  if (kept) {
    return kept
  }

  const projects = Object.fromEntries(Object.entries(document.projects).map(([
    name,
    project,
  ]) => {
    const poleis = poleisOfProject({
      document,
      project,
    })
    const [only] = poleisOfProject({
      document,
      project: {
        ...project,
        poleis: undefined,
      },
    })

    return [
      name,
      {
        poleis,
        byItself: poleis.length === 1 && poleis[0] === only,
      },
    ]
  }))
  known.set(
    document,
    projects,
  )

  return projects
}
