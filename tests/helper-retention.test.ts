import { expect, test } from 'vitest'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { applyHelper, needsMain } from '#routine-helper/state.ts'

const event = ({
  seq,
  type,
  data,
}: {
  seq: number
  type: string
  data: unknown
}) => ({
  id: `event-${seq}`,
  at: '2026-12-22T00:00:00.000Z',
  seq,
  type,
  data,
}) as unknown as TitanEvent

const freshState = () => ({
  cards: {
    closed: {
      id: 'closed',
      hidden: true,
      outcome: { state: 'done' },
    },
    shown: {
      id: 'shown',
      outcome: { state: 'done' },
    },
    open: { id: 'open' },
  },
  eventIds: { 'wake:100:handled': 100 },
  sessions: {},
}) as unknown as TitanState

const events = [
  event({
    seq: 150,
    type: 'titan.helper-started',
    data: {
      id: 'batch-1',
      tasks: [
        'closed',
        'shown',
        'open',
      ],
      prompt: '',
      seqs: [
        50,
        120,
        130,
      ],
    },
  }),
  event({
    seq: 200,
    type: 'titan.helper-finished',
    data: {
      batch: 'batch-1',
      outcomes: [
        {
          task: 'closed',
          status: 'handled',
          summary: 'Closed one needs main',
        },
        {
          task: 'closed',
          status: 'still_waiting',
          summary: 'Closed one waits',
        },
        {
          task: 'shown',
          status: 'still_waiting',
          summary: 'Visible one waits',
        },
        {
          task: 'open',
          status: 'still_waiting',
          summary: 'Open one waits',
        },
      ],
    },
  }),
  event({
    seq: 210,
    type: 'titan.helper-acknowledged',
    data: {
      batches: ['batch-1'],
      through: 200,
    },
  }),
]

const run = ({ upTo }: { upTo: number }) => {
  const state = freshState()

  for (const item of events.slice(
    0,
    upTo,
  )) {
    applyHelper({
      state,
      event: item,
    })
  }

  return state.helper!
}

test(
  'a handled update leaves the state once the wake cursor passes it, and a closed hidden card'
  + ' loses its outcomes once they are shown or need no one, while unshown ones stay',
  () => {
    const finished = run({ upTo: 2 })
    expect(finished.handled).toEqual([
      120,
      130,
    ])
    expect(finished.outcomes.map(outcome => outcome.summary)).toEqual([
      'Closed one needs main',
      'Visible one waits',
      'Open one waits',
    ])
    const acknowledged = run({ upTo: 3 })
    expect(acknowledged.outcomes.map(outcome => outcome.summary)).toEqual([
      'Visible one waits',
      'Open one waits',
    ])
  },
)

test(
  'replaying the same events gives the same helper state and offers no old outcome to Titan again',
  () => {
    const live = run({ upTo: 3 })
    const replayed = run({ upTo: 3 })
    expect(replayed).toEqual(live)
    const offered = live.outcomes.filter(
      outcome => needsMain({ outcome }) && outcome.seq > (live.delivered ?? 0),
    )
    expect(offered).toEqual([])
  },
)
