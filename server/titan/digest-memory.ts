import { memoryDir, readMemory, titanMemoryFiles } from '#memory/files.ts'
import { OWNER_FILE } from '#memory/names.ts'
import type { TitanState } from '#core/model.ts'

export interface MemoryText {
  file: string
  text: string
}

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
      `Read and edit the Markdown files below with ordinary file tools, regardless of what your harness remembers. The owner, polis, worker and archive files are under ${memoryDir()}. Each project and Titan keeps memory.md in its own folder.`,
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
