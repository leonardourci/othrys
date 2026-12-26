import { isDeepStrictEqual } from 'node:util'
import type { TitanState } from '#store/model.ts'
import type { TitanProject } from '#projects/model.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { readSettingsFile, TITAN_IDENTITY_FIELDS, type SettingsDocument } from './file.ts'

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
      detached,
    }

    if (project.repo) {
      shown.path = project.repo
    }

    if (project.github) {
      shown.github = [...project.github]
    }

    const group = layout.find(saved => saved.name === name)?.group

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
    accountLabels: Object.fromEntries(Object.entries(document.accounts ?? {})
      .map(([
        name,
        account,
      ]) => [
        name,
        accountLabel({
          name,
          account,
        }),
      ])),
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

  if (next.projectsRevision === state.projectsRevision
    && isDeepStrictEqual(
      next.accountLabels,
      state.accountLabels,
    )
    && isDeepStrictEqual(
      next.projects,
      state.projects,
    )
    && isDeepStrictEqual(
      next.config,
      state.config,
    )) {
    return state
  }

  return next
}
