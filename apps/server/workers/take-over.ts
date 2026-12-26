import { setTimeout as delay } from 'node:timers/promises'
import { nativeIdle } from '#agents/native-work.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { untakenInputs } from '#messages/received.ts'
import { mayRun } from '#pauses/gate.ts'
import type { RunnerConnection } from '#runner/connection.ts'
import type { HeldSummary } from '#runner/frames.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import type { Card } from '#tasks/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import { handoffPending } from './handoff-checkout.ts'
import { closedTask } from './host.ts'
import type { AgentRef } from './model.ts'
import { sessionId } from './session-attachments.ts'

// A runner that greeted Othrys answers at once; one that hangs here must not keep the Titan from starting.
const CATCH_UP_MS = 10_000

type HostedCard = Card & { agent: AgentRef }

// The agents an earlier Othrys left in the runner, as the one that starts goes on with them.
export function createTakeOver({
  titanId,
  live,
  runner,
  open,
  stopAgain,
}: {
  titanId: string
  live: Map<string, Live>
  runner?: Pick<RunnerConnection, 'claim'>
  open({
    card,
    held,
  }: {
    card: HostedCard
    held: HeldSummary
  }): Live
  stopAgain({ entry }: { entry: Live }): Promise<void>
}) {
  const taken = new Map<string, HeldSummary>()

  const goesOn = ({
    state,
    card,
  }: {
    state: TitanState
    card: Card
  }): HostedCard | undefined => {
    const { agent } = card

    if (agent?.host !== 'othrys' || !mayRun({
      state,
      card,
      account: null,
    })) {
      return undefined
    }

    const current = card.id === TITAN_CARD
      ? state.config?.titan.session === sessionId({ agent })
      : !closedTask({ card }) && !handoffPending({
        titanId,
        task: card.id,
      })

    return current ? {
      ...card,
      agent,
    } : undefined
  }

  const take = ({ card }: { card: HostedCard }): Live | undefined => {
    const held = runner?.claim({
      provider: card.agent.provider,
      id: card.agent.sessionId,
    })

    if (!held) {
      return undefined
    }

    try {
      const entry = open({
        card,
        held,
      })
      taken.set(
        sessionId({ agent: card.agent }),
        held,
      )

      return entry
    } catch (error) {
      log({
        level: 'warn',
        operation: 'session.take-over',
        titanId,
        taskId: card.id,
        error,
      })

      return undefined
    }
  }

  return {
    // Resolves once Othrys has read what each agent did while nobody listened.
    async takeOver() {
      const { state } = loadTitan({ titanId })
      const entries = Object.values(state.cards).flatMap(card => {
        const hosted = goesOn({
          state,
          card,
        })
        const entry = hosted && take({ card: hosted })

        return entry ? [entry] : []
      })
      await Promise.race([
        Promise.all(entries.map(entry => entry.caughtUp?.promise)),
        delay(
          CATCH_UP_MS,
          undefined,
          { ref: false },
        ),
      ])

      for (const entry of entries) {
        const work = entry.session?.snapshot().work

        if (entry.stopping && work?.runningTurns.length) {
          await stopAgain({ entry })
        } else {
          entry.stopping = false
        }
      }
    },
    // The last Othrys saved that this agent works, but stopped before it handed the input over.
    neverStarted: ({ session }: { session: string }) => {
      const entry = taken.has(session) ? live.get(session) : undefined

      return entry?.session !== undefined && entry.activity === 'working' && !entry.untaken.size
        && !entry.pendingDirect.size && nativeIdle({ work: entry.session.snapshot().work })
    },
    // Whether an input reached the agent of a session that was taken over; without one there is nothing to know.
    has: ({
      session,
      input,
    }: {
      session: string
      input: string
    }): boolean | undefined => {
      const held = taken.get(session)
      const entry = live.get(session)

      if (!held || !entry) {
        return undefined
      }

      return held.given.includes(input) || untakenInputs({ entry }).includes(input) || entry.pendingDirect.has(input)
    },
  }
}
