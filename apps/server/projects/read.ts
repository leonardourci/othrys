import { canonicalProjectPath, sameProjectPath } from './identity.ts'
import { statSync } from 'node:fs'
import { basename, isAbsolute, relative, sep } from 'node:path'
import type { TitanState } from '#store/model.ts'
import { TitanError } from '#store/errors.ts'
import { repoProjects, type TitanProject } from './model.ts'
import { landingRule } from '#tasks/delivery/model.ts'
import { titanConfig } from '#titan/config.ts'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { ownerPolis } from '#memory/owner-polis.ts'

export function projectsFor({ state }: { state: Pick<TitanState, 'projects'> }): TitanProject[] {
  return [...state.projects ?? []].sort((
    a,
    b,
  ) => Number(a.detached) - Number(b.detached)
    || a.name.localeCompare(b.name))
}

export function projectRows({
  state,
  projects = projectsFor({ state }),
}: {
  state: TitanState
  projects?: TitanProject[]
}) {
  return projects.map(p => ({
    name: p.name,
    path: p.path,
    state: p.detached ? 'detached' : 'attached',
    ...landingRule({ project: p }),
    ...(p.startCommand ? { startCommand: p.startCommand } : {}),
  }))
}

export function findProject({
  state,
  ref,
  attached = false,
  projects = projectsFor({ state }),
}: {
  state: TitanState
  ref: string
  attached?: boolean
  projects?: TitanProject[]
}): TitanProject {
  const candidates = projects.filter(p => !attached || !p.detached)
  const pathRef = ref.includes('/') || ref === '.' || ref === '..'
  const exact = candidates.find(p => p.path === ref || (pathRef && sameProjectPath({
    left: p.path,
    right: ref,
  })))
  const named = candidates.filter(p => p.name === ref)
  const byFolder = () => candidates.filter(p => p.path !== undefined && basename(p.path) === ref)
  const matches = exact ? [exact] : named.length ? named : byFolder()

  const [
    project,
    ...others
  ] = matches

  if (!project || others.length) {
    throw new TitanError({
      message: matches.length ? `project name is ambiguous: ${ref}; use its full path` : 'project not found',
      code: matches.length ? 'CONFLICT' : 'NOT_FOUND',
    })
  }

  return project
}

export function taskProject({
  state,
  ref,
}: {
  state: TitanState
  ref: string
}): string {
  let selected: TitanProject

  try {
    selected = findProject({
      state,
      ref,
    })
  } catch (error) {
    if (error instanceof TitanError && error.code === 'NOT_FOUND') {
      throw new TitanError({
        message: `project not attached: ${ref}`,
        code: 'NOT_FOUND',
        help: ['Run `othrys project list` for attached projects. Attach a project in the UI.'],
      })
    }

    throw error
  }

  if (selected.detached) {
    throw new TitanError({
      message: `project is detached: ${ref}`,
      code: 'NOT_FOUND',
      help: ['Re-attach the project before selecting it for new work'],
    })
  }

  return selected.name
}

export const projectRepo = ({
  state,
  name,
}: {
  state: Pick<TitanState, 'projects'>
  name?: string
}): string | undefined => repoProjects({ projects: state.projects ?? [] })
  .find(project => !project.detached && project.name === name)?.path

export function folderColumns({
  state,
  folder,
}: {
  state: Pick<TitanState, 'projects'>
  folder: string
}): string[] {
  return repoProjects({ projects: projectsFor({ state }) }).filter(project => {
    if (project.detached) {
      return false
    }

    const root = canonicalProjectPath({ path: project.path }) ?? project.path
    const fromRoot = relative(
      root,
      folder,
    )

    return !isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`)
  })
    .map(project => project.name)
}

export function projectFolder({ path }: { path: string }): string {
  try {
    const real = canonicalProjectPath({ path })

    if (real && statSync(real).isDirectory()) {
      return real
    }
  } catch { /* Missing paths cannot be attached. */ }

  throw new TitanError({
    message: `project folder not found: ${path}`,
    code: 'NOT_FOUND',
  })
}

export function sharingTitans({
  titanId,
  name,
}: {
  titanId: string
  name: string
}) {
  const polis = ownerPolis({ state: loadTitan({ titanId }).state })

  return titanIds().filter(id => id !== titanId)
    .flatMap(id => {
      const state = loadTitan({ titanId: id }).state
      const showsProject = projectsFor({ state }).some(p => !p.detached && p.name === name)

      if (!showsProject || ownerPolis({ state }) !== polis) {
        return []
      }

      return [
        {
          id,
          name: titanConfig({
            state,
            id,
          }).name,
          url: `/titan/${encodeURIComponent(id)}/`,
        },
      ]
    })
}

export const projectName = ({ path }: { path: string }) => basename(path) || path
