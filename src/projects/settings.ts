import { basename, dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { inform } from '#app/command-notices.ts'
import type { Meta } from '#app/command-meta.ts'
import { titanExists } from '#app/store.ts'
import { withWriter } from '#app/writer.ts'
import { titanProjects } from '#settings/overlay.ts'
import { titanEvent } from '#titan/titan.ts'
import type { ProjectSettings, SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { sameProjectPath } from './identity.ts'
import { projectName } from './read.ts'

// The settings.json entry for a project folder, under the name it is saved as.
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
    left: project.path,
    right: path,
  }))
}

// A folder's own name; when another project has it, the parent folder's name before it, then a number.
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

type ProjectChange = Partial<Pick<ProjectSettings, 'landing' | 'merge' | 'copy' | 'startCommand'>>

// Lists the Titan on the project, saving the folder as a new project first when settings.json has none for it.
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
    path,
    titans: [],
  }
  const others = project.titans.filter(id => id !== titanId)

  if (!project.titans.includes(titanId) && others.length) {
    inform({
      reason: `Project ${project.path} is also attached to Titan ${others.toSorted().join(', ')}`,
      clear: 'Choose which Titan should keep this project and detach it from the others in the UI',
    })
  }

  document.projects[name] = {
    ...project,
    ...change,
    titans: project.titans.includes(titanId) ? project.titans : [
      ...project.titans,
      titanId,
    ],
  }

  return document
}

// Takes Titans off a project; a project no Titan lists stays in the file with its settings.
export function detachProject({
  document,
  titanIds,
  path,
}: {
  document: SettingsDocument
  titanIds: string[]
  path: string
}): SettingsDocument {
  const found = projectEntry({
    document,
    path,
  })

  if (!found) {
    throw new TitanError({
      message: 'project not found',
      code: 'NOT_FOUND',
    })
  }

  const [
    name,
    project,
  ] = found
  document.projects[name] = {
    ...project,
    titans: project.titans.filter(id => !titanIds.includes(id)),
  }

  return document
}

// settings.json changed projects: each Titan that shows them records the change in its log, so its history, wakes and
// review questions follow it as they follow any project change. The file stays the truth; the log only records.
export async function recordProjectChanges({
  before,
  after,
  meta,
}: {
  before: SettingsDocument
  after: SettingsDocument
  meta: Pick<Meta, 'actor' | 'at'>
}): Promise<void> {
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

        for (const path of new Set([
          ...old,
          ...now,
        ].map(project => project.path))) {
          const was = old.find(project => project.path === path)
          const is = now.find(project => project.path === path) ?? {
            ...was!,
            detached: true,
          }

          if (isDeepStrictEqual(
            was,
            is,
          )) {
            continue
          }

          const decision = titanEvent({
            state: writer.state,
            meta,
            cardId: '$projects',
            change: {
              type: 'titan.project',
              data: {
                before: was ?? null,
                after: is,
                sharedWith: [],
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
