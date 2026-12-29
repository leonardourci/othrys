import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { queueUpdates } from '#titan/queue-updates.ts'
import { UPDATE_VERSION_MARK } from '#titan/wake-items.ts'
import type { HypnosPeriod } from './model.ts'

export function summaryInstructions({ period }: { period: HypnosPeriod }) {
  return `Read othrys hypnos --summary --period ${period.id} --json. Write one conversational Markdown message with an overview, meaningful results and existing task drawings, owner choices, decisions with basis and alternatives, and work still running. Use [@Title](othrys-task:ID) for tasks. Distinguish reports, gaps and native evidence. Save with othrys hypnos --write-summary <Markdown> --period ${period.id} --source <source> --expected-revision <summary.revision or 0> --event-id <stable-id>. Re-read on conflict.`
}

export function reportingInstructions({ period }: { period: HypnosPeriod }) {
  return `Report only what task logs cannot show. Use othrys hypnos --period ${period.id} --event-id <stable-id> with --decision <what> --why <why> --effect <effect for owner> --basis <owner instruction and reference or own choice> --alternatives <trade-offs>, or --result <what> --state done|open --proof <evidence>.`
}

export async function queueModeNotice({
  period,
  active,
  titanId,
  current,
  source,
}: {
  period: HypnosPeriod
  active: boolean
  titanId: string
  current(): boolean
  source?: string
}): Promise<boolean> {
  if (!titanExists({ titanId })) {
    return false
  }

  const state = active ? 'on' : 'off'
  const topic = `hypnos:${period.id}:summary:${titanId}`
  const id = source ? `${topic}${UPDATE_VERSION_MARK}${source}` : `hypnos:${period.id}:${state}:${titanId}`
  const at = active ? period.startedAt : period.endedAt!
  let detail = `Hypnos was turned on for all Titans at ${at}. Period ${period.id}. Follow the current <othrys-hypnos> context and keep ongoing work going.`

  if (!active) {
    detail = `Write the final summary. ${summaryInstructions({ period })} Away ended at ${at}. Keep work going.`
  } else if (source) {
    detail = `Update the summary. Read othrys hypnos --summary --period ${period.id} --json and save against its source and revision.`
  }

  return withWriter({
    titanId,
    fn: ({ writer }) => {
      if (!current()) {
        return false
      }

      if (Object.hasOwn(
        writer.state.eventIds,
        id,
      )) {
        return true
      }

      const toldOfStart = Object.hasOwn(
        writer.state.eventIds,
        `hypnos:${period.id}:on:${titanId}`,
      )

      if (!active && !source && !toldOfStart) {
        return true
      }

      applyDecision({
        writer,
        decision: queueUpdates({
          state: writer.state,
          meta: {
            id,
            at: new Date().toISOString(),
          },
          items: [
            {
              card: TITAN_CARD,
              episode: active || source ? id : `${topic}${UPDATE_VERSION_MARK}end`,
              reason: {
                kind: 'instruction unread',
                detail,
              },
              checkOnce: true,
              mainOnly: true,
            },
          ],
        }),
      })

      return true
    },
  })
}
