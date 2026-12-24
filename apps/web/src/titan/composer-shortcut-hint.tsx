import { useSyncExternalStore } from 'react'
import { CHIP_CHARACTER } from '#titan/mentions.ts'
import { shortcutLabel } from '#web-shared/shortcuts.ts'
import type { ChatDrafts } from './chat-drafts.ts'
import { draftView } from './draft.ts'

export function ComposerShortcutHint({ drafts }: { drafts: ChatDrafts }) {
  const hasTypedText = useSyncExternalStore(
    drafts.subscribe,
    () => {
      const { display } = draftView({ text: drafts.read().text })
      const plainText = display.replaceAll(
        CHIP_CHARACTER,
        '',
      )

      return plainText.trim() !== ''
    },
  )
  const label = `${shortcutLabel({ id: 'focus-composer' })} to focus`

  return <span className="composer-hint" data-typed={hasTypedText || undefined} aria-hidden="true">{label}</span>
}
