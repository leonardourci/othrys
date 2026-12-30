import { relative } from 'node:path'
import { readSettingsFile } from '#settings/file.ts'
import type { TitanState } from '#store/model.ts'
import { othrysHome } from '#store/paths.ts'
import { MEMORY_BYTES_PER_TOKEN } from './context.ts'
import { memoryPath, projectFile, titanFile } from './files.ts'
import { OWNER_FILE, PROJECT_MEMORY_TOKENS, START_MEMORY_TOKENS, WORKERS_FILE } from './names.ts'
import { readNotes, withoutMarkers } from './notes.ts'

export interface MemoryGroup {
  files: string[]
  limit: number
  setting: string
}

export const startFiles = ({ titanId }: { titanId: string }) => [
  OWNER_FILE,
  titanFile({ titanId }),
]

export const attachedProjects = ({ state }: { state: TitanState }) => (state.projects ?? [])
  .filter(project => !project.detached)

export function memoryGroups({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): MemoryGroup[] {
  const { document } = readSettingsFile()

  return [
    {
      files: startFiles({ titanId }),
      limit: document.titans[titanId]?.memoryTokens ?? START_MEMORY_TOKENS,
      setting: `titans.${titanId}.memoryTokens`,
    },
    {
      files: [WORKERS_FILE],
      limit: document.global.workersMemoryTokens,
      setting: 'global.workersMemoryTokens',
    },
    ...attachedProjects({ state }).map(project => ({
      files: [projectFile({ project })],
      limit: document.projects[project.name]?.memoryTokens ?? PROJECT_MEMORY_TOKENS,
      setting: `projects.${project.name}.memoryTokens`,
    })),
  ]
}

export const homePath = ({ file }: { file: string }) => relative(
  othrysHome(),
  memoryPath({ file }),
)

export function noteTokens({ texts }: { texts: string[] }): number {
  const bytes = texts.reduce(
    (
      total,
      text,
    ) => total + Buffer.byteLength(withoutMarkers({ text })),
    0,
  )

  return Math.ceil(bytes / MEMORY_BYTES_PER_TOKEN)
}

export function memoryUse({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}) {
  return memoryGroups({
    titanId,
    state,
  }).map(({
    files,
    limit,
    setting,
  }) => {
    const tokens = noteTokens({ texts: files.map(file => readNotes({ file })) })

    return {
      files: files.map(file => homePath({ file })),
      tokens,
      limit,
      over: tokens > limit,
      setting,
    }
  })
}
