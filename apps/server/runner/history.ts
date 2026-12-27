import type { HostedEvent, InputReceipt } from '#agents/provider.ts'

const ENDED_TURNS = 50

const inputOf = ({ event }: { event: HostedEvent }): string | undefined => {
  if (typeof event !== 'object') {
    return undefined
  }

  if (event.type === 'given') {
    return event.input
  }

  return event.type === 'input' ? event.receipt.inputId : undefined
}

const isReceipt = ({
  event,
  phase,
}: {
  event: HostedEvent
  phase: InputReceipt['phase']
}) => typeof event === 'object' && event.type === 'input' && event.receipt.phase === phase

const startsSomething = ({ event }: { event: HostedEvent }) => event !== 'finished' && !isReceipt({
  event,
  phase: 'settled',
}) && !(typeof event === 'object' && (event.type === 'usage' || event.type === 'ended'))

const outlivesTurn = ({ event }: { event: HostedEvent }) => event === 'working' || typeof event === 'object' && [
  'given',
  'input',
  'quota',
  'compaction',
  'turn-ended',
].includes(event.type)

export function sessionHistory() {
  let current: HostedEvent[] = []
  let ended: {
    turn: string
    events: HostedEvent[]
  }[] = []
  const given = new Set<string>()

  const endTurn = ({ event }: { event: Extract<HostedEvent, { type: 'turn-ended' }> }) => {
    const settled = new Set([
      ...event.outcome.inputIds,
      ...current.flatMap(known => isReceipt({
        event: known,
        phase: 'refused',
      }) ? inputOf({ event: known }) ?? [] : []),
    ])
    const waiting = current.filter(known => {
      const input = inputOf({ event: known })

      return input !== undefined && !settled.has(input)
    })
    const events = current.filter(known => !waiting.includes(known)
      && outlivesTurn({ event: known }))
    ended = [
      ...ended,
      {
        turn: event.outcome.turn,
        events: [
          ...events,
          event,
        ],
      },
    ].slice(-ENDED_TURNS)
    current = waiting
  }

  // KEEP: A long turn has thousands of events, so what a later one of the same step replaces is dropped.
  const withoutReplaced = ({ event }: { event: HostedEvent }) => typeof event !== 'object' ? current : current.filter(known => {
    if (typeof known !== 'object') {
      return true
    }

    const sameStep = (event.type === 'tool' || event.type === 'thinking') && known.type === event.type
      && known.id === event.id

    return !sameStep && !(event.type === 'usage' && known.type === 'usage')
  })

  const remember = ({ event }: { event: HostedEvent }) => {
    const last = current.at(-1)
    const continues = typeof last === 'object' && last.type === 'text' && typeof event === 'object'
      && event.type === 'text' && event.append && event.id === last.id

    if (continues) {
      current[current.length - 1] = {
        ...last,
        text: last.text + event.text,
      }

      return
    }

    current = withoutReplaced({ event })
    const over = typeof event === 'object' && (event.type === 'tool' || event.type === 'thinking') && !event.running

    if (!over && (current.length || startsSomething({ event }))) {
      current.push(event)
    }
  }

  return {
    add({ event }: { event: HostedEvent }) {
      if (typeof event === 'object' && event.type === 'given') {
        given.add(event.input)
      }

      if (typeof event === 'object' && event.type === 'input' && event.receipt.phase === 'refused') {
        given.delete(event.receipt.inputId)
      }

      if (typeof event === 'object' && event.type === 'turn-ended') {
        endTurn({ event })
      } else if (typeof event !== 'object' || event.type !== 'work') {
        remember({ event })
      }
    },
    saved({ turn: saved }: { turn: string }) {
      ended = ended.slice(ended.findIndex(({ turn }) => turn === saved) + 1)
    },
    given: () => [...given],
    unsaved: () => [
      ...ended.flatMap(({ events }) => events),
      ...current,
    ],
  }
}
