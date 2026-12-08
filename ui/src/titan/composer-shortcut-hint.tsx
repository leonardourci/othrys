import { useSyncExternalStore } from 'react'
import { CHIP_CHARACTER } from '#titan/mentions.ts'
import { shortcutLabel } from '#web-shared/shortcuts.ts'
import type { ChatDrafts } from './chat-drafts.ts'
import { draftView } from './draft.ts'

export function ComposerShortcutHint({ drafts }: { drafts: ChatDrafts }) {
  const typed = useSyncExternalStore(
    drafts.subscribe,
    () => draftView({ text: drafts.read().text }).display.replaceAll(
      CHIP_CHARACTER,
      '',
    ).trim() !== '',
  )

  // It stays mounted when hidden, so the room it keeps beside the text never changes.
  return <span className="composer-hint" data-typed={typed || undefined} aria-hidden="true">{shortcutLabel({ id: 'focus-composer' })}</span>
}
