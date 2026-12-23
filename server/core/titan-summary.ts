import { ownerPolis } from '#memory/owner-polis.ts'
import type { TitanEvent, TitanState } from './model.ts'
import type { TitanSummary } from './server-titans.ts'
import { titanIdentity } from './server-state.ts'
import { titanConfig } from '#titan/config.ts'
import { readEvents } from './event-log.ts'
import { homeScoped } from '#store/paths.ts'
import { projectsFor } from '#projects/read.ts'
import { liveTask } from '#tasks/select.ts'
import { titanWorking } from '#titan/chat-queue.ts'
import { join } from 'node:path'
import { readLog } from '#store/log.ts'
import { titanFiles } from '#store/file-home.ts'
import { nativeHome } from './native-home.ts'
import type { NativeFact } from './native-state.ts'

export const CREATION_PREFIX = 'titan-create:'
// Lines read from the head of titan.log for its first decision before falling back to the event index.
const FIRST_EVENT_LINES = 64

type FirstEvent = Pick<TitanEvent, 'id' | 'at'>

// A Titan's first event never changes, so each is read once it exists.
const firstEvents = new Map<string, FirstEvent>()

// A Titan is created by the first decision in its titan.log; reading that line spares building the index of every log it has.
function firstLoggedEvent({ titanId }: { titanId: string }): FirstEvent | null {
  let first: FirstEvent | null = null
  readLog({
    path: join(
      titanFiles({
        home: nativeHome().path,
        titan: titanId,
      }),
      'titan.log',
    ),
    readOnly: true,
    limit: FIRST_EVENT_LINES,
    accept: ({ entry }) => {
      if (!first && (entry as NativeFact).event) {
        first = {
          id: entry.id,
          at: entry.at,
        }
      }
    },
  })

  return first
}

function firstEvent({ titanId }: { titanId: string }): FirstEvent | null {
  const key = homeScoped({ titanId })
  const known = firstEvents.get(key)

  if (known) {
    return known
  }

  const event = firstLoggedEvent({ titanId }) ?? readEvents({
    titanId,
    limit: 1,
  })[0] ?? null

  if (event) {
    firstEvents.set(
      key,
      event,
    )
  }

  return event
}

const creationAttempt = ({ event }: { event: FirstEvent | null }) => {
  if (!event?.id.startsWith(CREATION_PREFIX)) {
    return undefined
  }

  return event.id.slice(CREATION_PREFIX.length)
}

// A Titan whose log has no readable first event sorts last.
const createdAt = ({ event }: { event: FirstEvent | null }) => Date.parse(event?.at ?? '')
  || Number.MAX_SAFE_INTEGER

export function summarize({
  id,
  state,
  initial,
}: {
  id: string
  state: TitanState
  initial?: FirstEvent | null
}): TitanSummary {
  try {
    const config = titanConfig({
      state,
      id,
    })
    const cards = Object.values(state.cards).filter(c => liveTask({ card: c }))
    const needsYou = cards.filter(card => Boolean(card.needsYou))
    const projects = projectsFor({ state }).filter(p => !p.detached)
      .map(p => {
        const tasks = cards.filter(c => c.project === p.name)

        const live = tasks.filter(c => c.agent && (c.sessionActivity ?? c.activity) === 'working')
        const unanswered = tasks.filter(card => Boolean(card.needsYou))

        return {
          name: p.name,
          ...p.path ? { path: p.path } : {},
          live: live.length,
          needsYou: unanswered.length,
        }
      })

    const first = initial === undefined ? firstEvent({ titanId: id }) : initial

    return {
      needsYou: needsYou.length,
      id,
      polis: ownerPolis({ state }),
      identity: titanIdentity({ titanId: id }),
      creationAttempt: creationAttempt({ event: first }),
      name: config.name,
      icon: config.icon,
      order: config.position ?? createdAt({ event: first }),
      titan: config.titan.name,
      working: titanWorking({ state }),
      projects,
    }
  } catch {
    return unreadableSummary({ id })
  }
}

// A Titan that cannot be read stays in the list, last, so opening it reports why.
export const unreadableSummary = ({ id }: { id: string }): TitanSummary => ({
  id,
  name: id,
  order: Number.MAX_SAFE_INTEGER,
  titan: 'could not be loaded',
  projects: [],
})
