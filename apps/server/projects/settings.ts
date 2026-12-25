import { basename, dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { inform } from '#cli/command-notices.ts'
import type { Meta } from '#cli/command-meta.ts'
import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { titanProjects } from '#settings/overlay.ts'
import { titanEvent } from '#titan/titan.ts'
import type { ProjectSettings, SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { sameProjectPath } from './identity.ts'
import { git } from './git.ts'
import { githubRepository } from '#tasks/delivery/proof.ts'
import { projectName, sharingTitans } from './read.ts'

export function projectEntry({
  document,
  path,
}: {
  document: SettingsDocument
  path: string
}): [string, ProjectSettings] | undefined {
  return Object.entries(document.projects).find(([
    , project,
  ]) => sameProjectPath({
    left: project.repo,
    right: path,
  }))
}

export async function githubLinks({ path }: { path: string }): Promise<string[]> {
  const origin = await git({
    cwd: path,
    args: [
      'config',
      '--get',
      'remote.origin.url',
    ],
  })
  const repository = origin.ok ? githubRepository({ url: origin.out }) : undefined

  return repository ? [repository] : []
}

export function freeName({
  names,
  path,
}: {
  names: string[]
  path: string
}): string {
  const base = projectName({ path })
  const parent = `${basename(dirname(path))}-${base}`
  let name = names.includes(base) ? parent : base

  for (let n = 2; names.includes(name); n++) {
    name = `${parent}-${n}`
  }

  return name
}

type ProjectChange = Partial<Pick<ProjectSettings, 'landing' | 'merge' | 'copy' | 'startCommand' | 'github'>>

export function attachProject({
  document,
  titanId,
  path,
  change = {},
}: {
  document: SettingsDocument
  titanId: string
  path: string
  change?: ProjectChange
}): SettingsDocument {
  const found = projectEntry({
    document,
    path,
  })
  const name = found?.[0] ?? freeName({
    names: Object.keys(document.projects),
    path,
  })
  const project: ProjectSettings = found?.[1] ?? {
    repo: path,
    titans: [],
  }
  const polisOf = ({ id }: { id: string }) => document.titans[id]?.polis ?? DEFAULT_POLIS
  const polis = polisOf({ id: titanId })
  const others = project.titans.filter(id => id !== titanId && polisOf({ id }) === polis)

  if (!project.titans.includes(titanId) && others.length) {
    inform({
      reason: `Project ${path} is also attached to Titan ${others.toSorted().join(', ')}`,
      clear: 'Choose which Titan should keep this project and detach it from the others in the UI',
    })
  }

  const attached = {
    ...project,
    ...change,
    titans: project.titans.includes(titanId) ? project.titans : [
      ...project.titans,
      titanId,
    ],
  }
  document.projects = {
    ...document.projects,
    [name]: attached,
  }

  return document
}

export function detachProject({
  document,
  titanIds,
  name,
}: {
  document: SettingsDocument
  titanIds: string[]
  name: string
}): SettingsDocument {
  const project = document.projects[name]

  if (!project) {
    throw new TitanError({
      message: 'project not found',
      code: 'NOT_FOUND',
    })
  }

  document.projects[name] = {
    ...project,
    titans: project.titans.filter(id => !titanIds.includes(id)),
  }

  return document
}

export async function recordProjectChanges({
  before,
  after,
  meta,
}: {
  before: SettingsDocument
  after: SettingsDocument
  meta: Pick<Meta, 'actor' | 'at' | 'id'>
}): Promise<void> {
  if (isDeepStrictEqual(
    before.projects,
    after.projects,
  )) {
    return
  }

  const titanIds = new Set([
    ...Object.values(before.projects),
    ...Object.values(after.projects),
  ].flatMap(project => project.titans))

  for (const titanId of [...titanIds].filter(id => titanExists({ titanId: id })).toSorted()) {
    await withWriter({
      titanId,
      fn: ({ writer }) => {
        if (writer.state.config?.removed || writer.state.config?.removing) {
          return
        }

        const layout = writer.state.projects
        const shown = ({ document }: { document: SettingsDocument }) => titanProjects({
          document,
          titanId,
          layout,
        })
        const old = shown({ document: before })
        const now = shown({ document: after })

        const names = new Set([
          ...old,
          ...now,
        ].map(project => project.name))
        const changes = [...names].flatMap(name => {
          const was = old.find(project => project.name === name)
          const is = now.find(project => project.name === name) ?? (was && {
            ...was,
            detached: true,
          })

          if (!is || isDeepStrictEqual(
            was,
            is,
          )) {
            return []
          }

          return [
            {
              name,
              was,
              is,
            },
          ]
        })

        for (const [
          index,
          {
            name,
            was,
            is,
          },
        ] of changes.entries()) {
          const decision = titanEvent({
            state: writer.state,
            meta: index === changes.length - 1 ? meta : {
              ...meta,
              id: undefined,
            },
            cardId: '$projects',
            change: {
              type: 'titan.project',
              data: {
                before: was ?? null,
                after: is,
                sharedWith: !is.detached && (!was || was.detached)
                  ? sharingTitans({
                    titanId,
                    name,
                  })
                  : [],
              },
            },
          })

          if ('event' in decision) {
            writer.append({ event: decision.event })
          }
        }
      },
    })
  }
}
