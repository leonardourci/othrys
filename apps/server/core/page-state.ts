import type { TitanState } from './model.ts'
import type { TitanMessage } from '#titan/model.ts'
import { ownerActor } from './actors.ts'
import type { Card } from '#tasks/model.ts'
import type { AgentSession } from '#workers/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { cardReference } from './card-reference.ts'
import { isDeepStrictEqual } from 'node:util'
import { jsonCopyOnce, jsonCopyReusing } from './json-copy.ts'
import { isManagedTask, knownCards, liveTask } from '#tasks/select.ts'

export interface PageInterest {
  cards: string[]
  hidden: boolean
}
type ServerOnly = 'eventIds' | 'contextNotes' | 'titanMessages'
export type PageState = Omit<TitanState, ServerOnly>

function ownerMessage({ messages }: {
  messages: TitanState['titanMessages']
}): TitanState['titanOwnerMessage'] {
  const ownerSend = ({ message }: { message: TitanMessage }) =>
    ownerActor({ actor: message.actor }) && message.action === 'send'
  const latest = messages?.findLast(message => ownerSend({ message }))

  return latest && {
    id: latest.id,
    task: latest.task,
    text: latest.text,
  }
}

const pageCards = new WeakMap<Card, Card>()

// One page card per card, so a card that did not change is not copied for the page again.
function pageCard({ card }: { card: Card }): Card {
  const known = pageCards.get(card)

  if (known) {
    return known
  }

  const visible = { ...card }
  delete visible.steering
  delete visible.externalSources
  pageCards.set(
    card,
    visible,
  )

  return visible
}

export function pageShows({
  card,
  interest,
}: {
  card: Card
  interest: PageInterest
}): boolean {
  return card.id === TITAN_CARD || interest.hidden || interest.cards.includes(card.id)
    || liveTask({ card })
}

function pageSession({
  session,
  state,
  interest,
}: {
  session: AgentSession
  state: TitanState
  interest: PageInterest
}): boolean {
  const card = session.taskId && state.cards[session.taskId]

  if (session.id === state.config?.titan.session) {
    return true
  }

  return Boolean(card && pageShows({
    card,
    interest,
  }))
}

export function pageState({
  state,
  interest,
}: {
  state: TitanState
  interest: PageInterest
}): PageState {
  const page: PageState & Partial<Pick<TitanState, ServerOnly>> = {
    ...state,
    titanOwnerMessage: ownerMessage({ messages: state.titanMessages }),
  }
  delete page.titanMessages
  delete page.eventIds
  delete page.contextNotes
  const cards: Record<string, Card> = {}
  const references: Record<string, Card> = {}

  for (const card of Object.values(knownCards({ state }))) {
    if (pageShows({
      card,
      interest,
    })) {
      cards[card.id] = pageCard({ card })
    } else if (!isManagedTask({ card })) {
      references[card.id] = cardReference({ card })
    }
  }

  return {
    ...page,
    cards,
    references,
    sessions: Object.fromEntries(Object.entries(state.sessions ?? {}).filter(([
      , session,
    ]) => pageSession({
      session,
      state,
      interest,
    }))),
    keys: Object.fromEntries(Object.entries(state.keys).filter(([
      , id,
    ]) => Object.hasOwn(
      cards,
      id,
    ) || Object.hasOwn(
      references,
      id,
    ))),
  }
}

function copyEach<Values extends object>({
  previous,
  values,
}: {
  previous?: Values
  values: Values
}): Values {
  return Object.fromEntries(Object.entries(values).flatMap(([
    key,
    value,
  ]) => {
    const copy = jsonCopyOnce({
      previous: previous?.[key as keyof Values],
      value,
    })

    return copy === undefined ? [] : [
      [
        key,
        copy,
      ],
    ]
  })) as Values
}

// Titan state is replaced, never changed in place, so only the tasks, sessions and fields that changed are copied.
export function pageStateCopies({ state }: { state(): TitanState }): () => PageState {
  let latest: {
    state: TitanState
    copy: PageState
  } | undefined

  const check = ({ current, copy }: { current: TitanState, copy: PageState }) => {
    const { cards, sessions = {}, ...fields } = pageState({ state: current, interest: { cards: [], hidden: true } })
    // a fresh shallow copy keeps the page cards' own cache out of the comparison
    const fresh = jsonCopyReusing({ previous: undefined, value: { ...fields, cards: Object.fromEntries(Object.keys(cards).map(id => { const card = { ...current.cards[id] } as Partial<Card>; delete card.steering; delete card.externalSources; return [id, card] })), sessions } }) as PageState
    const parts = (['cards', 'sessions', ...Object.keys(fields)] as (keyof PageState)[]).filter(key => !isDeepStrictEqual(fresh[key], copy[key]))
    if (parts.length) {
      const stale = new Error(`STALE PAGE COPY: ${parts.join(', ')}`)
      setImmediate(() => { throw stale })
    }
  }

  return () => {
    const current = state()

    if (latest?.state === current) {
      check({ current, copy: latest.copy })
      return latest.copy
    }

    const previous = latest?.copy
    const {
      cards,
      sessions = {},
      ...fields
    } = pageState({
      state: current,
      interest: {
        cards: [],
        hidden: true,
      },
    })
    const copy: PageState = {
      ...copyEach<Omit<PageState, 'cards' | 'sessions'>>({
        previous,
        values: fields,
      }),
      cards: copyEach({
        previous: previous?.cards,
        values: cards,
      }),
      sessions: copyEach({
        previous: previous?.sessions,
        values: sessions,
      }),
    }
    latest = {
      state: current,
      copy,
    }

    check({ current, copy })
    return copy
  }
}
