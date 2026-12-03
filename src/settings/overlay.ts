import type { TitanState } from '#app/model.ts'
import type { TitanProject } from '#projects/model.ts'
import { readSettingsFile, TITAN_IDENTITY_FIELDS, type SettingsDocument } from './file.ts'

// The projects a Titan shows: the ones listing it, and as detached every project no Titan lists, so any Titan may
// attach it again. Their groups are board layout, which stays in the Titan's log.
export function titanProjects({
  document,
  titanId,
  layout = [],
}: {
  document: SettingsDocument
  titanId: string
  layout?: TitanProject[]
}): TitanProject[] {
  return Object.entries(document.projects).flatMap(([
    name,
    project,
  ]) => {
    const detached = !project.titans.length

    if (!detached && !project.titans.includes(titanId)) {
      return []
    }

    const shown: TitanProject = {
      name,
      path: project.path,
      detached,
    }
    const group = layout.find(saved => saved.path === project.path)?.group

    if (group) {
      shown.group = structuredClone(group)
    }

    for (const key of [
      'landing',
      'merge',
      'copy',
    ] as const) {
      if (project[key] !== undefined) {
        Object.assign(
          shown,
          { [key]: project[key] },
        )
      }
    }

    if (project.startCommand) {
      shown.startCommand = structuredClone(project.startCommand)
    }

    return [shown]
  })
}

// A Titan's state with what settings.json holds for it: its name, icon, polis and start command, and its projects.
export function withSettings({
  state,
  titanId,
  read = readSettingsFile(),
}: {
  state: TitanState
  titanId: string
  read?: Pick<ReturnType<typeof readSettingsFile>, 'document' | 'revision'>
}): TitanState {
  const { document } = read
  const projects = titanProjects({
    document,
    titanId,
    layout: state.projects,
  })
  const next: TitanState = {
    ...state,
    projects,
    projectsRevision: read.revision,
  }
  const own = document.titans[titanId]

  if (state.config && own) {
    const config = {
      ...state.config,
      name: own.name ?? state.config.name,
    }

    for (const key of TITAN_IDENTITY_FIELDS) {
      delete config[key]

      if (own[key] !== undefined) {
        Object.assign(
          config,
          { [key]: own[key] },
        )
      }
    }

    next.config = config
  }

  return next
}
