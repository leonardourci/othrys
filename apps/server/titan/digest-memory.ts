import { memoryDir, projectFile } from '#memory/files.ts'
import { attachedProjects, openProjects, startFiles } from '#memory/limits.ts'
import { readNotes } from '#memory/notes.ts'
import type { TitanState } from '#store/model.ts'
import { MEMORY_CONTEXT_INSTRUCTIONS, type MemoryText } from '#memory/context.ts'

export const titanMemory = ({
  titanId,
  state,
  supplied = [],
  onlyOwner = false,
}: {
  titanId: string
  state: TitanState
  supplied?: string[]
  onlyOwner?: boolean
}): MemoryText[] => {
  const open = openProjects({ state }).map(project => projectFile({ project }))
  const attached = attachedProjects({ state }).map(project => projectFile({ project }))
  // KEEP: Notes the session already has stay supplied, so the project's next card does not send them whole again.
  const projects = attached.filter(file => open.includes(file) || supplied.includes(file))
  const files = new Set([
    ...startFiles({ titanId }),
    ...onlyOwner ? [] : projects,
  ])

  return [...files].map(file => ({
    file,
    text: readNotes({ file }),
  }))
}

export function memoryParts({ memory }: { memory: MemoryText[] }): Map<string, string> {
  const parts = new Map([
    [
      'memory',
      `${MEMORY_CONTEXT_INSTRUCTIONS} This applies whatever memory your harness keeps. The owner, worker and archive files are under ${memoryDir()}. Each project and Titan keeps memory.md in its own folder. A project's notes are supplied while it has an open card; read its memory.md before you work on a project without one.`,
    ],
  ])

  for (const {
    file,
    text,
  } of memory) {
    parts.set(
      `memory:${file}`,
      text,
    )
  }

  return parts
}
