import { useEffect, useRef } from 'react'
import type { OwnerInput } from '#computer/owner-input.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { sendInput } from './addresses.ts'

// KEEP: What the owner does in the picture, one after the other. Letters typed while one is on its way go together.
export function useHands({
  titanId,
  task,
  refused,
}: {
  titanId: string
  task: string
  refused({ reason }: { reason: string }): void
}) {
  const waiting = useRef<OwnerInput[]>([])
  const sending = useRef(false)
  const { does } = useStableActions({
    actions: {
      does: async ({ input }: { input: OwnerInput }) => {
        const last = waiting.current.at(-1)

        if (last && 'text' in last && 'text' in input) {
          last.text += input.text
        } else {
          waiting.current.push({ ...input })
        }

        if (sending.current) {
          return
        }

        sending.current = true

        for (let next = waiting.current.shift(); next; next = waiting.current.shift()) {
          const reason = await sendInput({
            titanId,
            task,
            input: next,
          }).catch(() => 'Othrys did not answer')

          if (reason) {
            waiting.current = []
            refused({ reason })
          }
        }

        sending.current = false
      },
    },
  })
  useEffect(
    () => () => {
      waiting.current = []
    },
    [],
  )

  return does
}
