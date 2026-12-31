import { newsIsOver } from './card-feed.ts'
import { isUpdate } from './context-notes.ts'
import { isNotice, staleNotice } from './notices.ts'
import { clip } from '#oracle/text.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { taskDone } from '#tasks/select.ts'
import { eventReasons, reasonLine } from './wake-reasons.ts'
import { heardAndPassed, settledCheckItem, upsertWakeItem, wakeItemTopic } from './wake-items.ts'
import { TITAN_CARD } from './identity.ts'

const NEWER_LINE_CHARS = 200

export function observeWakeEvent({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): void {
  const notes = state.contextNotes

  if (notes) {
    const current = notes.filter(note => !staleNotice({
      state,
      note,
      event,
    }) && !newsIsOver({
      state,
      note,
    }))

    if (current.length !== notes.length) {
      state.contextNotes = current
    }
  }

  if (event.type === 'card.linked') {
    state.contextNotes = state.contextNotes?.filter(note => !settledCheckItem({
      state,
      note,
    }))
  }

  if (event.type === 'titan.wakes-observed') {
    const checked = new Set(event.data.checked)
    const episodes = new Set(event.data.items.map(item => item.episode))
    state.contextNotes = state.contextNotes?.filter(note => !note.episode || !checked.has(note.task ?? '') || episodes.has(note.episode))

    for (const item of event.data.items) {
      if (state.processedUpdates?.[`episode:${item.episode}`]) {
        continue
      }

      upsertWakeItem({
        state,
        note: {
          id: `${event.id}:${item.episode}`,
          source: event.id,
          seq: event.seq,
          text: reasonLine({
            state,
            ...item.reason,
          }),
          task: item.card === TITAN_CARD ? undefined : item.card,
          report: !isNotice({ note: { wake: item.reason } }),
          wake: item.reason,
          episode: item.episode,
          checkOnce: item.checkOnce,
          mainOnly:item.mainOnly,
          from: event.actor,
        },
      })
    }

    return
  }

  if (event.type === 'task.worker-line') {
    state.contextNotes = state.contextNotes?.filter(note => note.task !== event.cardId
      || !note.episode || note.wake?.kind === 'checks' || note.wake?.kind === 'not confirmed')

    if (event.data.code === 'done' || event.data.code === 'waiting') {
      for (const note of state.contextNotes ?? []) {
        if (note.task === event.cardId && wakeItemTopic({note}) === 'report:blocked') {
          note.newerLine = clip({
            text: `${event.data.code}: ${event.data.text}`,
            size: NEWER_LINE_CHARS,
          })
        }
      }

      state.contextNotes = state.contextNotes?.filter(note => !heardAndPassed({note}))
    }
  }

  if (event.type === 'card.outcome') {
    const card = state.cards[event.cardId]

    if (card && taskDone({card})) {
      for (const note of state.contextNotes ?? []) {
        if (note.task === card.id && note.presented && isUpdate({ note })) {
          state.processedUpdates ??= {}
          state.processedUpdates[`record:${note.id}`] = true

          if (note.episode) {
            state.processedUpdates[`episode:${note.episode}`] = true
          }
        }
      }

      state.contextNotes = state.contextNotes?.filter(note => note.recorded
        || note.task !== card.id)
    }
  }

  if (event.type === 'titan.message' && event.data.toOwner) {
    return
  }

  for (const observed of eventReasons({
    state,
    event,
  })) {
    const reason = event.type === 'card.linked'
      ? {
        ...observed,
        pullRequestUrl:event.data.after?.url ?? event.data.before?.url,
      } : observed
    const existing = state.contextNotes?.find(note=>{
      const sameSource=note.source===event.id || note.id===event.id
      const sameReason=!note.wake || note.wake.kind===reason.kind
        && note.wake.pullRequestUrl===reason.pullRequestUrl

      return (note.report || isNotice({ note })) && sameSource && sameReason
    })

    if (existing) {
      existing.wake = reason

      continue
    }

    const titanOwnFact = !reason.card && event.cardId === TITAN_CARD
    const aboutNoTask = reason.kind === 'slot free' || titanOwnFact

    upsertWakeItem({
      state,
      note: {
        id: `${event.id}:${reason.kind}`,
        source: event.id,
        seq: event.seq,
        task: aboutNoTask ? undefined : reason.card ?? event.cardId,
        text: reasonLine({
          state,
          ...reason,
        }),
        report: !isNotice({ note: { wake: reason } }),
        wake: reason,
        from: event.actor,
      },
    })
  }
}
