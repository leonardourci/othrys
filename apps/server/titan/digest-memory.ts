import { memoryDir, readMemory, titanMemoryFiles } from '#memory/files.ts'
import { OWNER_FILE } from '#memory/names.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import { matchesProject } from '#projects/identity.ts'
import { projectsFor } from '#projects/read.ts'
import type { TitanState } from '#store/model.ts'
import { MEMORY_CONTEXT_INSTRUCTIONS, type MemoryText } from '#memory/context.ts'

const ownerMemoryFile = ({ file }: { file: string }) => file === OWNER_FILE || file.startsWith('poleis/')

export const titanMemory = ({
  titanId,
  state,
  onlyOwner = false,
}: {
  titanId: string
  state: TitanState
  onlyOwner?: boolean
}): MemoryText[] => {
  const open = Object.values(state.cards).filter(card => liveTask({ card }) && !taskDone({ card }))
  const active = new Set(projectsFor({ state }).filter(project => open.some(card => matchesProject({
    project,
    ref: card.project,
  })))
    .map(project => project.name))
  const projects = (state.projects ?? []).toSorted((
    a,
    b,
  ) => Number(active.has(b.name)) - Number(active.has(a.name)))

  return titanMemoryFiles({
    titanId,
    state: {
      ...state,
      projects,
    },
  }).filter(file => !onlyOwner || ownerMemoryFile({ file }))
    .map(file => ({
      file,
      text: readMemory({ file }),
    }))
}

export function memoryParts({ memory }: { memory: MemoryText[] }): Map<string, string> {
  const parts = new Map([
    [
      'memory',
      `${MEMORY_CONTEXT_INSTRUCTIONS} This applies whatever memory your harness keeps. The owner, polis, worker and archive files are under ${memoryDir()}. Each project and Titan keeps memory.md in its own folder.`,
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
