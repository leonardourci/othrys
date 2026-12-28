import { useEffect, useEffectEvent, useState } from 'react'
import type { SavedNote } from '#chat/note-reference.ts'
import { noteLabel } from '#chat/note-reference.ts'
import { NoteReference } from '#web-chat/note-reference.tsx'
import { NoteReferencesProvider } from '#web-chat/note-references.tsx'
import { InlineButton } from '#web-shared/ui/controls.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'

export function FollowingNotes({
  version,
  read,
  show,
}: {
  version: number
  read({ version }: { version: number }): Promise<SavedNote[]>
  show({ note }: { note: SavedNote }): void
}) {
  const [
    notes,
    setNotes,
  ] = useState<SavedNote[]>([])
  const [
    failed,
    setFailed,
  ] = useState(false)
  const [
    attempt,
    retry,
  ] = useState(0)
  const readVersion = useEffectEvent(read)
  useEffect(
    () => {
      let current = true
      setNotes([])
      setFailed(false)
      readVersion({ version }).then(found => {
        if (current) {
          setNotes(found)
        }
      })
        .catch(() => {
          if (current) {
            setFailed(true)
          }
        })

      return () => {
        current = false
      }
    },
    [
      version,
      attempt,
    ],
  )

  if (failed) {
    return (
      <p className="m-0 px-4 py-1.5 text-meta text-red" role="alert">
        Notes for this version could not be loaded.{' '}
        <InlineButton onClick={() => retry(value => value + 1)}>Retry</InlineButton>
      </p>
    )
  }

  if (!notes.length) {
    return null
  }

  const label = notes.length === 1 ? 'After your note' : `After your ${notes.length} notes`

  return (
    <div className="border-b border-line px-4 py-1.5 text-meta text-muted">
      <NoteReferencesProvider
        notes={Object.fromEntries(notes.map(note => [
          note.id,
          note,
        ]))}
        open={({ note }) => () => show({ note })}
      >
        <Popover label={`Notes followed by version ${version}`} trigger={label}>
          {() => notes.map(note => (
            <NoteReference
              key={note.id}
              id={note.id}
              fallback={noteLabel(note)}
              standalone
            />
          ))}
        </Popover>
      </NoteReferencesProvider>
    </div>
  )
}
