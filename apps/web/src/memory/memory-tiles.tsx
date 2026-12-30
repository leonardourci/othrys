import { disclosureValue } from '#web-shared/ui/disclosure.ts'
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

function Tile({
  name,
  icon,
  detail,
  open,
}: {
  name: string
  icon: string
  detail: string
  open(): void
}) {
  return (
    <li className="contents">
      <Button
        className="min-w-0 justify-start gap-2.5 rounded-control border-line text-left enabled:hover:border-slate"
        onClick={open}
      >
        <span className="grid size-7 shrink-0 place-items-center rounded-control bg-slate/7 text-slate"><Icon name={icon} size={ICON_SIZE.control} /></span>
        <span className="flex min-w-0 flex-col">
          <b className="truncate">{name}</b>
          <span className="text-meta text-muted">{detail}</span>
        </span>
      </Button>
    </li>
  )
}

export function MemoryTiles({
  memories,
  files,
  documents,
  open,
}: {
  memories: OpenMemory[]
  files: MemoryFile[]
  documents?: {
    count: number
    open(): void
  }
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
      <Button
        className="-ml-2.25 text-muted"
        aria-expanded={expanded}
        onClick={() => setExpanded(disclosureValue({
          current: expanded,
          opened: true,
          closed: false,
        }))}
      >
        {total ? `${count} · ${sizeLabel({ bytes: total })}` : count}
        <DisclosureChevron expanded={expanded} />
      </Button>
      {expanded && (
        <ul className="grid w-full grid-cols-memories gap-2">
          {memories.map(memory => (
            <Tile
              key={memory.file}
              name={memory.name}
              icon={memory.icon}
              detail={sizeLabel({ bytes: bytesOf(memory) })}
              open={() => open({ memory })}
            />
          ))}
          {documents && (
            <Tile
              name="Documents"
              icon="documents"
              detail={documents.count === 1 ? '1 document' : `${documents.count} documents`}
              open={documents.open}
            />
          )}
        </ul>
      )}
    </div>
  )
}
