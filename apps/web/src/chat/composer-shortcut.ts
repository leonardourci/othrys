import { useEffect } from 'react'
import { matchesShortcut } from '#web-shared/shortcuts.ts'
import { useModalCard } from '#web-shared/ui/modal-card.ts'
import { focusAtEnd } from './composer-editable.ts'

const COMPOSER = '.composer .composer-text'

export const chatAround = ({ from }: { from: Element | null }) => from?.closest('.chat-frame') ?? null

const chatComposer = ({ from }: { from: Element | null }) =>
  chatAround({ from })?.querySelector<HTMLElement>(COMPOSER) ?? null

const shownTitanComposer = ({ titanId }: { titanId: string }) =>
  document.querySelector<HTMLElement>(`[data-titan-workspace="${CSS.escape(titanId)}"] .titan-chat ${COMPOSER}`)

export function focusChatComposer({ from }: { from: Element | null }) {
  const composer = chatComposer({ from })

  if (composer) {
    focusAtEnd({ field: composer })
  }
}

export function useComposerShortcut({
  titanId,
  reveal,
}: {
  titanId: string
  reveal?({ composer }: { composer: HTMLElement }): boolean
}) {
  useEffect(
    () => {
      const focusComposer = (event: KeyboardEvent) => {
        const handled = event.isComposing || event.defaultPrevented

        if (handled || !matchesShortcut({
          id: 'focus-composer',
          event,
        })) {
          return
        }

        const focusedChatComposer = chatComposer({ from: document.activeElement })
        const modalChat = useModalCard.getState()?.querySelector('.chat-frame') ?? null
        const composer = focusedChatComposer
          ?? chatComposer({ from: modalChat })
          ?? shownTitanComposer({ titanId })

        if (!composer) {
          return
        }

        if (!composer.checkVisibility()) {
          if (reveal?.({ composer })) {
            event.preventDefault()
          }

          return
        }

        focusAtEnd({ field: composer })
        const composerTookFocus = document.activeElement === composer

        if (composerTookFocus) {
          event.preventDefault()
        }
      }

      window.addEventListener(
        'keydown',
        focusComposer,
      )

      return () => window.removeEventListener(
        'keydown',
        focusComposer,
      )
    },
    [
      titanId,
      reveal,
    ],
  )
}
