import { loadTitan, titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { queueUpdates } from '#titan/queue-updates.ts'
import { UPDATE_VERSION_MARK } from '#titan/wake-items.ts'
import type { HypnosPeriod } from './model.ts'
import type { PeriodLocation } from './paths.ts'

export type SummaryRequest = PeriodLocation & { reportsSince?: string }

function noticeId({
  titanId,
  period,
  active,
}: PeriodLocation & { active: boolean }) {
  return `hypnos:${period.id}:${active ? 'on' : 'off'}:${titanId}`
}

export function recoverSteering({
  titanId,
  periods,
  finalNotice,
  requestSummary,
}: {
  titanId: string
  periods: Iterable<HypnosPeriod>
  finalNotice({ ...location }: PeriodLocation): void
  requestSummary({ ...request }: SummaryRequest): void
}) {
  if (!titanExists({ titanId })) {
    return
  }

  const { eventIds } = loadTitan({ titanId }).state

  for (const period of periods) {
    if (!period.endedAt) {
      continue
    }

    const location = {
      titanId,
      period,
    }
    const started = Object.hasOwn(
      eventIds,
      noticeId({
        ...location,
        active: true,
      }),
    )
    const ended = Object.hasOwn(
      eventIds,
      noticeId({
        ...location,
        active: false,
      }),
    )

    if (started && !ended) {
      finalNotice(location)
    } else {
      requestSummary({
        ...location,
        reportsSince: ended ? period.endedAt : period.startedAt,
      })
    }
  }
}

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
  version,
}: {
  period: HypnosPeriod
  active: boolean
  titanId: string
  current(): boolean
  version?: string
}): Promise<boolean> {
  if (!current() || !titanExists({ titanId })) {
    return false
  }

  const topic = `hypnos:${period.id}:summary:${titanId}`
  const id = version ? `${topic}${UPDATE_VERSION_MARK}${version}` : noticeId({
    titanId,
    period,
    active,
  })
  const at = active ? period.startedAt : period.endedAt!
  let detail = `Hypnos was turned on for all Titans at ${at}. Period ${period.id}. Follow the current <othrys-hypnos> context and keep ongoing work going.`

  if (!active) {
    detail = `Write the final summary. ${summaryInstructions({ period })} Away ended at ${at}. Keep work going.`
  } else if (version) {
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
        noticeId({
          titanId,
          period,
          active: true,
        }),
      )

      if (!active && !version && !toldOfStart) {
        return true
      }

      // KEEP: A start saved after an update would take its place; the saved start asks for the update again.
      if (active && version && !toldOfStart) {
        return false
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
              episode: version ? id : `${topic}${UPDATE_VERSION_MARK}${active ? 'start' : 'end'}`,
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
