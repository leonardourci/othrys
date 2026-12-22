import type { TitanState } from '#core/model.ts'
import type { ContextNote } from './context-notes.ts'
import { waitingOnOwner } from '#tasks/worker-wait.ts'
import { TITAN_CARD } from './identity.ts'

export function wakeItemTopic({ note }: { note: ContextNote }): string {
  if (note.topic) {
    return note.topic
  }

  if (note.quotaAccount) {
    return `quota:${note.quotaAccount}`
  }

  if (note.helper) {
    return 'helper result'
  }

  if (note.wake) {
    return `${note.wake.kind}:${note.wake.pullRequestUrl ?? ''}`
  }

  const code = /^(done|blocked|needs-you|reply):/.exec(note.text)?.[1]

  if (code) {
    return `report:${code}`
  }

  return note.task ? 'report' : `report:${note.from??'unknown'}`
}

export function upsertWakeItem({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): void {
  const topic = wakeItemTopic({ note })
  const notes = state.contextNotes ?? []
  const at = notes.findIndex(saved => saved.report
    && (saved.task ?? TITAN_CARD) === (note.task ?? TITAN_CARD)
    && wakeItemTopic({ note: saved }) === topic)
  const previous = notes[at]
  const next = {
    ...note,
    topic,
    source: note.source ?? note.id,
    deliveries: note.deliveries ?? 0,
    episode: note.episode,
    checkOnce: note.checkOnce ?? false,
    helper: note.helper ?? false,
    mainOnly: note.mainOnly ?? false,
    routine: note.routine ?? false,
    handled: note.handled ?? false,
    wake: note.wake,
  }

  if (!previous) {
    state.contextNotes = [
      ...notes,
      next,
    ]

    return
  }

  const changed = previous.text !== note.text
  const newInformation = note.episode ? note.episode !== previous.episode : changed
  notes[at] = {
    ...previous,
    ...next,
    id: newInformation ? note.id : previous.id,
    deliveries: newInformation ? 0 : previous.deliveries ?? 0,
    shown: newInformation ? false : previous.shown,
    presented: newInformation ? false : previous.presented,
    presentedSeq: !changed && previous.presented ? note.seq : previous.presentedSeq,
    helperAttempted: newInformation ? false : previous.helperAttempted,
  }
  state.contextNotes = notes
}

export function normalizeWakeItems({ state }: { state: TitanState }): void {
  const previous = state.contextNotes ?? []
  state.contextNotes = []

  for (const note of previous) {
    if (note.report && !note.handled) {
      upsertWakeItem({
        state,
        note: {
          ...note,
          deliveries:note.deliveries ?? (note.shown ? 1 : 0),
        },
      })
    } else if (!note.report) {
      state.contextNotes.push(note)
    }
  }
}

export function ownerWakeItem({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): boolean {
  const card = note.task && state.cards[note.task]

  return !!card && waitingOnOwner({card})
}

export function pendingWakeItems({state}: {state: TitanState}): ContextNote[] {
  return (state.contextNotes ?? []).filter(note => note.report && !note.handled
    && !ownerWakeItem({
      state,
      note,
    }) && !state.cards[note.task ?? '']?.hidden)
}

export function wakeItemDue({note}: {note: ContextNote}): boolean {
  const limit = note.checkOnce || note.quotaAccount ? 1 : 2

  return !note.helperAttempted && (note.deliveries ?? 0) < limit
}

export function withWakeAttention({state}: {state:TitanState}): TitanState {
  const missed = new Map<string, ContextNote[]>()

  for (const note of pendingWakeItems({state})) {
    if (note.task && !note.checkOnce && !note.quotaAccount && (note.deliveries ?? 0) >= 2) {
      missed.set(
        note.task,
        [
          ...missed.get(note.task) ?? [],
          note,
        ],
      )
    }
  }

  let cards = state.cards

  for (const card of Object.values(state.cards)) {
    const previous = card.attention.filter(item => item.kind === 'unhandled-update')
    const current = missed.get(card.id) ?? []
    const attention = current.map(note => ({
      key:`unhandled-update:${note.id}`,
      kind:'unhandled-update',
      text:note.text,
      blocking:false,
    }))
    const unchanged = previous.length === attention.length && previous.every((
      item,
      index,
    ) =>
      item.key === attention[index]!.key && item.text === attention[index]!.text)

    if (unchanged) {
      continue
    }

    if (cards === state.cards) {
      cards = {...cards}
    }

    cards[card.id] = {
      ...card,
      attention:[
        ...card.attention.filter(item => item.kind !== 'unhandled-update'),
        ...attention,
      ],
    }
  }

  return cards === state.cards ? state : {
    ...state,
    cards,
  }
}
