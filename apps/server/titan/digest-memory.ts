import { memoryDir, readMemory, titanMemoryFiles } from '#memory/files.ts'
import { OWNER_FILE } from '#memory/names.ts'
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
}): MemoryText[] => titanMemoryFiles({
  titanId,
  state,
}).filter(file => !onlyOwner || ownerMemoryFile({ file }))
  .map(file => ({
    file,
    text: readMemory({ file }),
  }))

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
