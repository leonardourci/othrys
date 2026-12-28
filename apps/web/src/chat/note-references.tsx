import type { ReactNode } from 'react'
import type { SavedNote } from '#chat/note-reference.ts'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { EMPTY_NOTE_REFERENCES, NoteReferencesContext, type NoteReferences } from './note-reference.tsx'

function SavedNoteContent({
  note,
  link,
}: {
  note: SavedNote
  link?: ReactNode
}) {
  return (
    <div className="mb-(--block-gap) border-l-2 border-gold-line pl-2.5 text-muted" data-note-context>
      {link ?? <span>{note.quote}</span>}
      <NoteReferencesContext value={EMPTY_NOTE_REFERENCES}>
        <RichText text={note.words} />
      </NoteReferencesContext>
    </div>
  )
}

export function NoteReferencesProvider({
  notes = {},
  open,
  children,
}: Omit<NoteReferences, 'render' | 'notes'> & {
  notes?: Record<string, SavedNote>
  children: ReactNode
}) {
  return (
    <NoteReferencesContext
      value={{
        notes,
        open,
        render: SavedNoteContent,
      }}
    >
      {children}
    </NoteReferencesContext>
  )
}
