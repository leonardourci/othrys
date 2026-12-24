import { useState } from 'react'
import type { MemoryFile } from '#memory/files.ts'
import type { OpenMemory } from '#web-memory/memory-dialog.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'

const BYTES_IN_KB = 1024

const sizeLabel = ({ bytes }: { bytes: number }) => {
  if (!bytes) {
    return 'empty'
  }

  return bytes < BYTES_IN_KB ? `${bytes} B` : `${(bytes / BYTES_IN_KB).toFixed(1)} KB`
}

export function MemoryTiles({
  memories,
  files,
  open,
}: {
  memories: OpenMemory[]
  files: MemoryFile[]
  open({ memory }: { memory: OpenMemory }): void
}) {
  const [
    expanded,
    setExpanded,
  ] = useState(true)
  const sizes = new Map(files.map(({
    file,
    bytes,
  }) => [
    file,
    bytes,
  ]))
  const bytesOf = ({ file }: { file: string }) => sizes.get(file) ?? 0
  const total = memories.reduce(
    (
      sum,
      { file },
    ) => sum + bytesOf({ file }),
    0,
  )
  const count = memories.length === 1 ? '1 file' : `${memories.length} files`

  return (
    <div className="flex w-full flex-col items-start gap-1.5">
      <Button className="-ml-2.25 text-muted" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {total ? `${count} · ${sizeLabel({ bytes: total })}` : count}
        <DisclosureChevron expanded={expanded} />
      </Button>
      {expanded && (
        <ul className="grid w-full grid-cols-memories gap-2">
          {memories.map(memory => (
            <li key={memory.file} className="contents">
              <Button
                className="min-w-0 justify-start gap-2.5 rounded-control border-line text-left enabled:hover:border-polis"
                onClick={() => open({ memory })}
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-control bg-polis/7 text-polis"><Icon name={memory.icon} size={ICON_SIZE.control} /></span>
                <span className="flex min-w-0 flex-col">
                  <b className="truncate">{memory.name}</b>
                  <span className="text-meta text-muted">{sizeLabel({ bytes: bytesOf(memory) })}</span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
