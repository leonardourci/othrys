import type { TitanState } from '#store/model.ts'
import type { ContextNote } from './context-notes.ts'
import { waitingOnOwner } from '#tasks/worker-wait.ts'
import { TITAN_CARD } from './identity.ts'
import type { WakeKind } from './wake-reasons.ts'

// KEEP: What stands before the mark names the item; a later version of it takes its place.
export const UPDATE_VERSION_MARK = '#'

const HELD_FOR_OWNER = new Set<WakeKind>([
  'checks',
  'wait recheck',
  'no outcome',
])

export function settledCheckItem({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): boolean {
  const url = note.wake?.pullRequestUrl

  if (note.wake?.kind !== 'checks' || !note.task || !url) {
    return false
  }

  const pullRequest = state.cards[note.task]?.links.find(link => link.kind === 'github_pr'
    && (link.url === url || link.aliases?.includes(url)))

  return pullRequest?.state === 'merged' || pullRequest?.state === 'closed'
}

export function wakeItemTopic({ note }: { note: ContextNote }): string {
  const scheduleNotice = note.wake?.kind === 'schedule'
  const reminderMessage = note.wake?.kind === 'reminder due' && !!note.episode
  const scheduled = scheduleNotice || reminderMessage

  if (scheduled || note.episode?.startsWith('hypnos:')) {
    const [name = ''] = (note.episode ?? note.id).split(UPDATE_VERSION_MARK)

    return name
  }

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

const accumulatesWorkerMessages = ({ topic }: { topic: string }) => topic === 'report' || topic === 'report:reply'
  || topic.startsWith('report:') && ![
    'report:done',
    'report:blocked',
    'report:needs-you',
  ].includes(topic)

export function upsertWakeItem({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): void {
  if (settledCheckItem({
    state,
    note,
  })) {
    return
  }

  const topic = wakeItemTopic({ note })
  const notes = state.contextNotes ?? []
  const at = notes.findIndex(saved => saved.report === note.report
    && (saved.task ?? TITAN_CARD) === (note.task ?? TITAN_CARD)
    && wakeItemTopic({ note: saved }) === topic)
  const previous = notes[at]
  const next = {
    ...note,
    topic,
    source: note.source ?? note.id,
    episode: note.episode,
    deliveries: note.deliveries ?? 0,
    checkOnce: note.checkOnce ?? false,
    helper: note.helper ?? false,
    mainOnly: note.mainOnly ?? false,
    routine: note.routine ?? false,
    handled: note.handled ?? false,
    newerLine: note.newerLine,
  }

  if (!previous) {
    state.contextNotes = [
      ...notes,
      next,
    ]

    return
  }

  const parts = previous.text.split('\n')
  const repeated = accumulatesWorkerMessages({ topic }) && parts.includes(note.text)
  const changed = previous.text !== note.text && !repeated
  const newInformation = note.episode ? note.episode !== previous.episode : changed
  notes[at] = {
    ...previous,
    ...next,
    text: repeated ? previous.text : accumulatesWorkerMessages({ topic }) && changed ? [
      ...parts,
      note.text,
    ].join('\n') : note.text,
    id: newInformation ? note.id : previous.id,
    seq: newInformation ? note.seq : previous.seq,
    deliveries: newInformation ? 0 : previous.deliveries ?? 0,
    shown: newInformation ? false : previous.shown,
    presented: newInformation ? false : previous.presented,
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

export function heldForOwner({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): boolean {
  const card = note.task && state.cards[note.task]
  const wakeKind = note.wake?.kind
  const stallCheckWait = !!note.episode && !!wakeKind && HELD_FOR_OWNER.has(wakeKind)

  return stallCheckWait && !!card && waitingOnOwner({card})
}

const wasHeard = ({ note }: { note: ContextNote }) =>
  note.shown === true || note.helperAttempted === true

// KEEP: Heard news stays saved until it is over, so the same line written again is no news.
export const isHeardNews = ({ note }: { note: ContextNote }) =>
  note.heardOnce === true && wasHeard({ note })

export function pendingWakeItems({state}: {state: TitanState}): ContextNote[] {
  return (state.contextNotes ?? []).filter(note => note.report && !note.handled
    && !isHeardNews({ note })
    && !settledCheckItem({
      state,
      note,
    })
    && !heldForOwner({
      state,
      note,
    }) && !state.cards[note.task ?? '']?.hidden)
}

export const reportText = ({ note }: { note: ContextNote }) => note.newerLine
  ? `${note.text} (newer line: ${note.newerLine})` : note.text

// KEEP: Titan or the helper has to hear of a blocked worker once; only then a newer waiting or done line closes the report.
export const heardAndPassed = ({ note }: { note: ContextNote }) =>
  note.newerLine !== undefined && wasHeard({ note })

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
