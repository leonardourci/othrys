import { readEvents } from '#core/event-log.ts'
import { randomUUID } from 'node:crypto'
import { cardStatus } from '#tasks/card-status.ts'
import { withAsyncRegistryLock } from '#store/storage.ts'
import { abortTask } from '#core/task-runtime.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { Host, Live } from '#core/host-types.ts'
import { loadTitan } from '#core/store.ts'
import type { Writer } from '#core/writer.ts'
import { applyDecision } from '#core/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Card } from '#tasks/model.ts'
import { mayRun, projectPause, runBlocker, scopeIncludes } from './gate.ts'
import { changePause } from './change.ts'
import { pendingSteering } from '#workers/steering.ts'

const RESUME_DETAIL_CHARS = 160

export function createPauseControl({
  titanId,
  live,
  write,
  host,
  stopHelper,
  trackedTools,
}: {
  titanId: string
  live: Map<string, Live>
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  host(): Host
  stopHelper(): void
  trackedTools(): Set<string>
}) {
  const pausedStops = new Set<string>()

  const workFor = ({
    card,
    processes,
  }: {
    card: Card
    processes: Set<string>
  }) => {
    const entries = [...live.values()].filter(entry => entry.task === card.id)
    const background = entries.flatMap(entry => {
      const work = entry.session?.snapshot().work.background

      return work?.knowledge === 'known' ? work.tasks.map(job => `${job.type} (${job.id})`) : []
    })
    const active = entries.some(entry => entry.activity === 'working')
    const orphanedTools = !entries.length && processes.has(card.id)

    return active || background.length || orphanedTools ? {
      task: card.id,
      jobs: [
        ...background,
        ...entries.flatMap(entry => [...entry.toolNames.values()]),
      ],
    } : undefined
  }

  const enforceNow = async () => {
    const state = loadTitan({ titanId }).state
    const processes = trackedTools()

    for (const card of Object.values(state.cards)) {
      const pause = runBlocker({
        state,
        card,
      })
      const hasSession = [...live.values()].some(entry => entry.task === card.id)
      const tracked = hasSession || processes.has(card.id)

      if (!pause || !tracked || pausedStops.has(card.id)) {
        continue
      }

      pausedStops.add(card.id)

      try {
        const work = workFor({
          card,
          processes,
        })

        if (work && card.interruptedWork?.id !== pause.id) {
          await write({
            fn: ({ writer }) => applyDecision({
              writer,
              decision: titanEvent({
                state: writer.state,
                cardId: card.id,
                meta: {
                  at: new Date().toISOString(),
                  actor: 'othrys',
                  id: `${pause.id}:interrupted:${card.id}`,
                },
                change: {
                  type: 'task.pause-interrupted',
                  data: {
                    pause: pause.id,
                    jobs: work.jobs,
                  },
                },
              }),
            }),
          })
        }

        const current = loadTitan({ titanId }).state

        if (mayRun({
          state: current,
          card: current.cards[card.id],
        })) {
          continue
        }

        abortTask({ task: card.id })
        await host().release({
          task: card.id,
          permanent: true,
        })
      } finally {
        pausedStops.delete(card.id)
      }
    }
  }

  const resumeWorkers = async ({ input }: { input?: string }) => {
    const restarted: string[] = []

    for (const task of Object.keys(loadTitan({ titanId }).state.cards)) {
      const state = loadTitan({ titanId }).state
      const card = state.cards[task]!
      const work = card.interruptedWork

      if (card.id === TITAN_CARD || !work || !mayRun({
        state,
        card,
      })) {
        continue
      }

      const queued = card.replies?.some(reply => reply.worker && reply.state === 'queued')
      const steering = pendingSteering({ card })[0]

      if (card.id !== input && !queued) {
        await host().send({
          card: card.id,
          actor: 'othrys',
          text: steering ? '' : 'Read the current task state and continue the work that was stopped.',
          steering: steering?.id,
          inputId: `${work.id}:pause-resume:${card.id}`,
        })
      }

      restarted.push(card.id)
    }

    return restarted
  }

  const pauseNow: Host['pause'] = async ({
    scope,
    resume,
    meta,
    ask,
    message,
    sourceTitan = titanId,
    input,
    ifPaused,
  }) => {
    const state = loadTitan({ titanId }).state

    if (ifPaused !== undefined && state.pause?.id !== ifPaused) {
      return { event: 'none: pause changed' }
    }

    if ('task' in scope) {
      scope = {
        task: findCard({
          state,
          ref: scope.task,
        }).id,
      }
    }

    if (meta.id && state.eventIds[meta.id] !== undefined) {
      return { event: 'none: duplicate' }
    }

    meta = {
      ...meta,
      id: meta.id ?? randomUUID(),
    }

    const inScope = ({ card }: { card: Card }) => scopeIncludes({
      scope,
      card,
    })
    const processes = trackedTools()
    const stopped = Object.values(state.cards).flatMap(card => {
      if (!inScope({ card }) || card.agent?.host !== 'othrys') {
        return []
      }

      const work = workFor({
        card,
        processes,
      })

      return work ? [work] : []
    })
    await write({
      fn: ({ writer }) => changePause({
        writer,
        scope,
        resume,
        meta,
        ask,
        message,
        sourceState: loadTitan({ titanId: sourceTitan }).state,
        stopped: resume ? [] : stopped,
      }),
    })

    if (!resume) {
      stopHelper()

      const affected = Object.values(state.cards).filter(card => inScope({ card }))

      for (const card of affected) {
        abortTask({ task: card.id })
      }

      await Promise.all(affected.map(card => host().release({
        task: card.id,
        permanent: true,
      })))

      return { paused: scope }
    }

    let previousPause = state.pause

    if ('task' in scope) {
      previousPause = state.cards[scope.task]?.pause
    } else if ('project' in scope) {
      previousPause = projectPause({
        pauses: state.projectPauses,
        project: scope.project,
      })
    }

    const pauseId = previousPause?.id
    const after = pauseId ? state.eventIds[pauseId] : undefined
    const changes = after === undefined ? [] : readEvents({
      titanId,
      after,
      types: [
        'task.worker-line',
        'task.created',
        'task.edited',
        'card.outcome',
        'card.linked',
        'card.replied',
      ],
    })
    const changed = [...new Set(changes.map(event => event.cardId))]
      .flatMap(id => {
        const card = state.cards[id]

        if (!card || !inScope({ card }) || card.id === TITAN_CARD) {
          return []
        }

        const latest = card.workerLog?.latest
        const status = cardStatus({
          card,
          cards: state.cards,
          sessions: state.sessions,
        })
        const detail = latest ? `${latest.code}: ${latest.text.slice(
          0,
          RESUME_DETAIL_CHARS,
        )}` : status.text

        return [`- ${card.title}: ${detail}`]
      })
    const recap = changed.length ? `Changes recorded while paused:\n${changed.join('\n')}` : 'No task changes were recorded while paused.'
    const restarted = await resumeWorkers({ input })
    const workers = restarted.length ? restarted.join(', ') : 'none'
    const summary = `Work resumed. Restarted workers: ${workers}.\n${recap}`

    const notifyTitan = input !== TITAN_CARD && mayRun({ state: loadTitan({ titanId }).state })
      && (state.pause || restarted.length)

    if (notifyTitan) {
      await host().titan({
        id: `${meta.id}:resume-summary`,
        actor: 'othrys',
        text: `<othrys-wake>${summary}</othrys-wake>`,
      })
    }

    return {
      resumed: scope,
      restarted,
      summary,
    }
  }

  const pause: Host['pause'] = ({ ...input }) => withAsyncRegistryLock({ fn: () => pauseNow(input) })
  const enforce = () => withAsyncRegistryLock({ fn: enforceNow })

  return {
    pause,
    enforce,
  }
}
