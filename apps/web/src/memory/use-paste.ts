import { useEffect, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useStableActions } from '#web-shared/stable.ts'
import { checkImages, pastedImages, uploadImage } from '#web-titan/image-upload.ts'

const LINK = /^https?:\/\/\S+$/

// Pasted pictures and links go to the caret of the raw text, or to the end while the Markdown shows.
export function usePaste({
  field,
  shown,
  text,
  edit,
  notify,
}: {
  field: RefObject<HTMLTextAreaElement | null>
  shown: RefObject<HTMLDivElement | null>
  text?: string
  edit({ text }: { text: string }): void
  notify({ text }: { text: string }): void
}) {
  const {
    insert,
    paste,
  } = useStableActions({
    actions: {
      insert({ added }: { added: string }) {
        if (field.current) {
          field.current.focus()
          document.execCommand(
            'insertText',
            false,
            added,
          )

          return
        }

        flushSync(() => edit({ text: `${text?.trimEnd()}\n\n${added}\n`.trimStart() }))
        shown.current?.scrollTo({ top: shown.current.scrollHeight })
      },
      async paste({
        event,
        signal,
      }: {
        event: ClipboardEvent
        signal: AbortSignal
      }) {
        const { clipboardData } = event

        if (!clipboardData || text === undefined) {
          return
        }

        const pasted = clipboardData.getData('text/plain').trim()
        const area = field.current
        const selected = area?.value.slice(
          area.selectionStart,
          area.selectionEnd,
        )
        const {
          images,
          failures,
        } = checkImages({ files: pastedImages({ clipboardData }) })

        if (images.length || failures.length) {
          event.preventDefault()
          failures.forEach(failure => notify({ text: failure }))

          for (const file of images) {
            try {
              insert({
                added: await uploadImage({
                  file,
                  signal,
                }),
              })
            } catch (error) {
              notify({ text: (error as Error).message })
            }
          }
        } else if (selected && LINK.test(pasted)) {
          event.preventDefault()
          insert({ added: `[${selected}](${pasted})` })
        } else if (!area && pasted) {
          event.preventDefault()
          insert({ added: pasted })
        }
      },
    },
  })
  useEffect(
    () => {
      const closing = new AbortController()
      const listen = (event: ClipboardEvent) => void paste({
        event,
        signal: closing.signal,
      })
      document.addEventListener(
        'paste',
        listen,
      )

      return () => {
        document.removeEventListener(
          'paste',
          listen,
        )
        closing.abort()
      }
    },
    [],
  )
}
