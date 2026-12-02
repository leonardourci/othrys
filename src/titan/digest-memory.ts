import { memoryDir, memoryText, titanFile, titanMemoryFiles } from '#memory/files.ts'
import type { TitanState } from '#app/model.ts'

export interface MemoryText {
  file: string
  text: string
}

export const titanMemory = ({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): MemoryText[] => titanMemoryFiles({
  titanId,
  state,
}).map(file => ({
  file,
  text: memoryText({ file }),
}))

// The owner's file and its polis's travel together; the Titan's and each project's are parts of their own, so a changed file is re-sent alone.
function memoryPart({
  file,
  titanId,
}: {
  file: string
  titanId: string
}): string {
  if (file === titanFile({ titanId })) {
    return 'memory'
  }

  if (file.startsWith('projects/')) {
    return `project-memory:${file}`
  }

  return 'owner'
}

// The digest parts the memory files fill, keyed as the digest checkpoints them.
export function memoryParts({
  titanId,
  memory,
}: {
  titanId: string
  memory: MemoryText[]
}): Map<string, string> {
  const parts = new Map<string, string>()

  for (const entry of memory) {
    const key = memoryPart({
      file: entry.file,
      titanId,
    })
    const before = parts.get(key)
    parts.set(
      key,
      before ? `${before}\n\n${entry.text}` : entry.text,
    )
  }

  parts.set(
    'memory',
    [
      `Your memory is the Markdown files under ${memoryDir()}, whatever memory your harness keeps of its own; read and edit them with ordinary file tools.`,
      parts.get('memory'),
    ].filter(Boolean).join('\n\n'),
  )

  return parts
}
