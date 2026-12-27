import { mayRun } from '#pauses/gate.ts'
import { liveTask } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { hostedTitan } from '#titan/titan.ts'
import { findTitanTurnToResume } from '#titan/wakes.ts'
import { handoffPending } from './handoff-checkout.ts'
import { closedTask, findWorkerTurnToResume, RUNNER_RESUME, STOPPED_RESUME, WORKER_RESUME, type CutCause } from './host.ts'
import type { createHostedDelivery } from '#messages/hosted-delivery.ts'
import type { AgentRef, AgentSession } from './model.ts'
import { steeringHeld } from '#messages/steering.ts'
import { lostInput } from './lost-input.ts'
import { loadTitan } from '#store/store.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import type { Writer } from '#store/writer.ts'

const NOTES: Record<CutCause, string> = {
  restart: 'Othrys stopped during this turn',
  outside: 'Something outside Othrys stopped the agent during this turn',
  runner: 'The runner, the process that runs the agents, stopped during this turn',
}

const RESUMES: Record<CutCause, string> = {
  restart: WORKER_RESUME,
  outside: STOPPED_RESUME,
  runner: RUNNER_RESUME,
}

export interface CutTurn {
  task: string
  resumeAttemptId: string
  text: string
  cause: CutCause
  carried?: string[]
  // Messages the resumed turn of Titan gives or points at.
  named?: string[]
  worker?: {
    agent: AgentRef
    startedAt: string
  }
}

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
      account: null,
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
        carried: turn.carried,
        named: turn.named,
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
      cause,
    })

    return resumeAttemptId ? {
      task: task.id,
      resumeAttemptId,
      text: RESUMES[cause],
      cause,
      worker: session.turnStartedAt ? {
        agent: session.agent,
        startedAt: session.turnStartedAt,
      } : undefined,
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
      carried,
      worker,
    } = cut

    if (task === TITAN_CARD) {
      await host().titan({
        id: resumeAttemptId,
        text,
        actor: 'othrys',
        carried,
      })

      return
    }

    try {
      const card = loadTitan({ titanId }).state.cards[task]
      const lost = worker && card ? await lostInput({
        titanId,
        card,
        ...worker,
      }) : undefined
      await send({
        card: task,
        text: lost ?? text,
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
  const resumeStopped = async ({
    session: id,
    cause,
  }: {
    session: string
    cause: CutCause
  }): Promise<void> => {
    const cut = await write({
      fn: ({ writer }) => {
        const session = writer.state.sessions?.[id]

        return session && !live.has(id) ? closeCutTurn({
          writer,
          session,
          cause,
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
