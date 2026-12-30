import { memoryDir, projectFile } from '#memory/files.ts'
import { attachedProjects, startFiles } from '#memory/limits.ts'
import { OWNER_FILE } from '#memory/names.ts'
import { readNotes } from '#memory/notes.ts'
import { matchesProject } from '#projects/identity.ts'
import type { TitanState } from '#store/model.ts'
import { MEMORY_CONTEXT_INSTRUCTIONS, type MemoryText } from '#memory/context.ts'

export const titanMemory = ({
  titanId,
  state,
  supplied = [],
  onlyOwner = false,
  tasks = [],
  text = '',
}: {
  titanId: string
  state: TitanState
  supplied?: string[]
  onlyOwner?: boolean
  tasks?: string[]
  text?: string
}): MemoryText[] => {
  const mentioned = ({ value }: { value?: string }) => {
    if (!value) {
      return false
    }

    const escaped = value.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    )

    return new RegExp(
      `(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`,
      'iu',
    ).test(text)
  }

  const cards = Object.values(state.cards).filter(card => tasks.includes(card.id)
    || mentioned({ value: card.id }))
  const projects = attachedProjects({ state }).filter(project => supplied.includes(projectFile({
    project,
  }))
    || mentioned({ value: project.name }) || mentioned({ value: project.path })
    || cards.some(card => matchesProject({
      project,
      ref: card.project,
    })))
    .map(project => projectFile({ project }))
  const files = new Set([
    ...onlyOwner ? [OWNER_FILE] : startFiles({ titanId }),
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
      `${MEMORY_CONTEXT_INSTRUCTIONS} This applies whatever memory your harness keeps. The owner, worker and archive files are under ${memoryDir()}. Each project and Titan keeps memory.md in its own folder. A project's notes arrive once per session or compaction, when a supplied card or message names the project, its folder or one of its task IDs. Column counts alone do not load notes; changes to notes already supplied still arrive.`,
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
