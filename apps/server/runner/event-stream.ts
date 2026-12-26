import type { HostedEvent } from '#agents/provider.ts'

// Keeps every event until its one reader takes it; text that streams while the reader is busy joins into one event.
export function eventStream() {
  const waiting: HostedEvent[] = []
  let wake = () => {}
  let ended = false
  let failure: Error | undefined

  const joins = ({
    last,
    event,
  }: {
    last?: HostedEvent
    event: HostedEvent
  }) => typeof last === 'object' && last.type === 'text' && typeof event === 'object'
    && event.type === 'text' && event.append && event.id === last.id
    ? {
      ...last,
      text: last.text + event.text,
    } : undefined

  return {
    push({ event }: { event: HostedEvent }) {
      if (ended) {
        return
      }

      const joined = joins({
        last: waiting.at(-1),
        event,
      })

      if (joined) {
        waiting.pop()
      }

      waiting.push(joined ?? event)
      wake()
    },
    end({ error }: { error?: Error } = {}) {
      ended = true
      failure ??= error
      wake()
    },
    async* read(): AsyncGenerator<HostedEvent> {
      try {
        for (;;) {
          const event = waiting.shift()

          if (event !== undefined) {
            yield event
          } else if (ended) {
            break
          } else {
            await new Promise<void>(resolve => {
              wake = resolve
            })
          }
        }
      } finally {
        ended = true
        waiting.length = 0
      }

      if (failure) {
        throw failure
      }
    },
  }
}
