import { compactCommand } from '#agents/compact-command.ts'
import type { HostedInput, InputReceipt } from '#agents/provider.ts'
import type { MainAnswers } from '#workers/session-seam.ts'

interface Way {
  input: HostedInput
  // Missing while the input still waits for its context, so the agent cannot have it yet.
  sent?: PromiseWithResolvers<void>
  stopped?: true
}

export function sessionInputs({
  main,
  refused,
}: {
  main?: MainAnswers
  refused({ input }: { input: HostedInput }): void
}) {
  let source: AsyncIterator<HostedInput> | undefined
  let unsentContext: string | undefined
  const onTheWay = new Map<string, Way>()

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
        const way: Way = { input }
        onTheWay.set(
          input.id,
          way,
        )

        if (contextSource) {
          try {
            keepContext({
              context: await contextSource.ask({
                kind: 'context',
                text: input.text,
              }),
            })
          } catch (error) {
            onTheWay.delete(input.id)
            throw error
          }
        }

        if (way.stopped) {
          continue
        }

        way.sent = Promise.withResolvers()

        return contextSource ? {
          ...input,
          context: takeContext(),
        } : input
      }
    },
    reported({ receipt }: { receipt: InputReceipt }) {
      onTheWay.get(receipt.inputId)?.sent?.resolve()
      onTheWay.delete(receipt.inputId)
      keepContext({ context: receipt.context })
    },
    ids: () => [...onTheWay.keys()],
    async beforeInterrupt({ cancelQueued }: { cancelQueued: boolean }) {
      if (cancelQueued) {
        for (const way of [...onTheWay.values()].filter(({ sent }) => !sent)) {
          way.stopped = true
          onTheWay.delete(way.input.id)
          refused({ input: way.input })
        }
      }

      await Promise.all([...onTheWay.values()].map(({ sent }) => sent?.promise))
    },
    end() {
      for (const { sent } of onTheWay.values()) {
        sent?.resolve()
      }

      onTheWay.clear()
    },
  }
}
