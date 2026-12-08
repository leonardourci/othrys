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

  return <span className="composer-hint" data-typed={typed || undefined} aria-hidden="true">{shortcutLabel({ id: 'focus-composer' })}</span>
}
