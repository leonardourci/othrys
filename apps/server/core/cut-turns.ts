import { mayRun } from '#pauses/gate.ts'
import { liveTask } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { hostedTitan } from '#titan/titan.ts'
import { findTitanTurnToResume } from '#titan/wakes.ts'
import { handoffPending } from '#workers/handoff-checkout.ts'
import { closedTask, findWorkerTurnToResume, STOPPED_RESUME, WORKER_RESUME, type CutCause } from '#workers/host.ts'
import type { createHostedDelivery } from '#workers/hosted-delivery.ts'
import type { AgentRef, AgentSession } from '#workers/model.ts'
import { steeringHeld } from '#workers/steering.ts'
import { log } from './diagnostics.ts'
import type { Host, Live } from './host-types.ts'
import type { Writer } from './writer.ts'

const NOTES: Record<CutCause, string> = {
  restart: 'Othrys stopped during this turn',
  outside: 'Something outside Othrys stopped the agent during this turn',
}

export interface CutTurn {
  task: string
  resumeAttemptId: string
  text: string
  cause: CutCause
}

// A turn that ended with its agent's process goes on once in the saved session, or stays interrupted for Titan or the owner.
export function createCutTurns({
  titanId,
  live,
  write,
  note,
  interrupt,
  send,
  host,
}: {
  titanId: string
  live: Map<string, Live>
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  note({ fn }: { fn: ({ writer }: { writer: Writer }) => void }): Promise<void>
  interrupt({
    writer,
    agent,
    note,
    resumeAttemptId,
  }: {
    writer: Writer
    agent: AgentRef
    note: string
    resumeAttemptId?: string
  }): void
  send: ReturnType<typeof createHostedDelivery>['send']
  host(): Host
}) {
  const findCut = ({
    writer,
    session,
    cause,
  }: {
    writer: Writer
    session: AgentSession
    cause: CutCause
  }): CutTurn | undefined => {
    const { state } = writer
    const task = session.taskId ? state.cards[session.taskId] : undefined

    if (!mayRun({
      state,
      card: task,
    })) {
      return undefined
    }

    if (session.id === state.config?.titan.session) {
      const turn = hostedTitan({ state }) ? findTitanTurnToResume({
        titanId,
        state,
        agent: session.agent,
        cause,
      }) : undefined

      return turn && {
        task: TITAN_CARD,
        resumeAttemptId: turn.resumeAttemptId,
        text: turn.resumeMessage,
        cause,
      }
    }

    const mayGoOn = task && liveTask({ card: task }) && !closedTask({ card: task })
      && !steeringHeld({ card: task }) && !handoffPending({
      titanId,
      task: task.id,
    })

    if (!mayGoOn) {
      return undefined
    }

    const resumeAttemptId = findWorkerTurnToResume({
      titanId,
      state,
      agent: session.agent,
    })

    return resumeAttemptId ? {
      task: task.id,
      resumeAttemptId,
      text: cause === 'restart' ? WORKER_RESUME : STOPPED_RESUME,
      cause,
    } : undefined
  }

  const closeCutTurn = ({
    writer,
    session,
    cause,
    resumable = true,
  }: {
    writer: Writer
    session: AgentSession
    cause: CutCause
    resumable?: boolean
  }): CutTurn | undefined => {
    const cut = resumable ? findCut({
      writer,
      session,
      cause,
    }) : undefined
    interrupt({
      writer,
      agent: session.agent,
      note: `${NOTES[cause]}. Send a message to continue it.`,
      resumeAttemptId: cut?.resumeAttemptId,
    })

    return cut
  }

  const resumeCutTurn = async ({ cut }: { cut: CutTurn }): Promise<void> => {
    const {
      task,
      resumeAttemptId,
      text,
      cause,
    } = cut

    if (task === TITAN_CARD) {
      await host().titan({
        id: resumeAttemptId,
        text,
        actor: 'othrys',
      })

      return
    }

    try {
      await send({
        card: task,
        text,
        actor: 'othrys',
        eventId: `${resumeAttemptId}:turn`,
        direct: true,
      })
    } catch (error) {
      const message = (error as Error).message
      log({
        level: 'error',
        operation: 'worker resume',
        error,
        titanId,
        taskId: task,
        correlationId: resumeAttemptId,
      })
      await note({
        fn: ({ writer }) => {
          const agent = writer.state.cards[task]?.agent

          if (agent) {
            interrupt({
              writer,
              agent,
              note: `${NOTES[cause]} and could not resume it: ${message}. Send a message to continue it.`,
            })
          }
        },
      })
    }
  }

  // A message that arrived since the stop has already started the agent again.
  const resumeStopped = async ({ session: id }: { session: string }): Promise<void> => {
    const cut = await write({
      fn: ({ writer }) => {
        const session = writer.state.sessions?.[id]

        return session && !live.has(id) ? closeCutTurn({
          writer,
          session,
          cause: 'outside',
        }) : undefined
      },
    })

    if (cut) {
      await resumeCutTurn({ cut })
    }
  }

  return {
    closeCutTurn,
    resumeCutTurn,
    resumeStopped,
  }
}
