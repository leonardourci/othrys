import { createContext, useContext, type ComponentProps, type ReactNode } from 'react'
import type { SavedNote } from '#chat/note-reference.ts'
import { noteLabel } from '#chat/note-reference.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'

export interface NoteReferences {
  notes: Record<string, SavedNote>
  open?({ note }: { note: SavedNote }): (() => void) | undefined
  render?({
    note,
    link,
  }: {
    note: SavedNote
    link?: ReactNode
  }): ReactNode
}

export const EMPTY_NOTE_REFERENCES: NoteReferences = { notes: {} }
export const NoteReferencesContext = createContext<NoteReferences>(EMPTY_NOTE_REFERENCES)

function NoteAnchor({
  className = '',
  ...props
}: ComponentProps<typeof Button>) {
  return <Button {...props} role="link" className={`min-h-0 max-w-full justify-start border-0 p-0 text-left font-chat text-chat leading-(--chat-line) text-gold underline ${className}`} />
}

export function NoteReference({
  id,
  fallback,
  standalone = false,
}: {
  id?: string
  fallback: ReactNode
  standalone?: boolean
}) {
  const context = useContext(NoteReferencesContext)
  const note = id !== undefined && Object.hasOwn(
    context.notes,
    id,
  ) ? context.notes[id] : undefined

  if (!note) {
    return standalone ? <p>{fallback}</p> : fallback
  }

  const version = note.drawing?.version
  const label = `${standalone ? '↳ ' : ''}${noteLabel(note)}${version === undefined ? '' : ` · v${version}`}`
  const accessible = `Show note on ${note.quote}${version === undefined ? '' : `, version ${version}`}`
  const open = context.open?.({ note })
  const link = open ? (
    <NoteAnchor
      className="p-0 text-left text-gold underline"
      aria-label={accessible}
      onClick={open}
    >{label}
    </NoteAnchor>
  ) : (
    <Popover
      inline
      as={NoteAnchor}
      label={accessible}
      trigger={label}
    >
      {() => context.render?.({ note })}
    </Popover>
  )

  return standalone && context.render ? context.render({
    note,
    link,
  }) : link
}
