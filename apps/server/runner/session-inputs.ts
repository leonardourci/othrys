import { compactCommand } from '#agents/compact-command.ts'
import type { HostedInput, InputReceipt } from '#agents/provider.ts'
import type { MainAnswers } from '#workers/session-seam.ts'

export function sessionInputs({
  main,
  refused,
}: {
  main?: MainAnswers
  refused({ input }: { input: HostedInput }): void
}) {
  let source: AsyncIterator<HostedInput> | undefined
  let stops = 0
  let unsentContext: string | undefined
  const onTheWay = new Map<string, PromiseWithResolvers<void> | undefined>()

  const keepContext = ({ context }: { context?: string }) => {
    unsentContext = [
      unsentContext,
      context,
    ].filter(Boolean).join('\n\n') || undefined
  }

  const takeContext = () => {
    const context = unsentContext
    unsentContext = undefined

    return context
  }

  return {
    from({ input }: { input: AsyncIterable<HostedInput> }) {
      source = input[Symbol.asyncIterator]()
    },
    async next(): Promise<HostedInput | undefined> {
      if (!source) {
        throw new Error('The session has no input to read yet')
      }

      for (;;) {
        const taken = await source.next()

        if (taken.done) {
          return undefined
        }

        const input = taken.value
        const takesContext = main?.answers({ kind: 'context' }) && !compactCommand({ text: input.text })
        const contextSource = takesContext ? main : undefined
        const stopsBefore = stops
        onTheWay.set(
          input.id,
          undefined,
        )

        if (contextSource) {
          try {
            keepContext({ context: await contextSource.ask({ kind: 'context' }) })
          } catch (error) {
            onTheWay.delete(input.id)
            throw error
          }
        }

        if (stopsBefore === stops) {
          onTheWay.set(
            input.id,
            Promise.withResolvers(),
          )

          return contextSource ? {
            ...input,
            context: takeContext(),
          } : input
        }

        onTheWay.delete(input.id)
        refused({ input })
      }
    },
    reported({ receipt }: { receipt: InputReceipt }) {
      onTheWay.get(receipt.inputId)?.resolve()
      onTheWay.delete(receipt.inputId)
      keepContext({ context: receipt.context })
    },
    ids: () => [...onTheWay.keys()],
    async beforeInterrupt({ cancelQueued }: { cancelQueued: boolean }) {
      if (cancelQueued) {
        stops += 1
      }

      await Promise.all([...onTheWay.values()].map(sent => sent?.promise))
    },
    end() {
      for (const sent of onTheWay.values()) {
        sent?.resolve()
      }

      onTheWay.clear()
    },
  }
}
