import { expect, test } from 'vitest'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { applyHelper, needsMain } from '#routine-helper/state.ts'

const event = ({
  seq,
  id,
  type,
  data,
}: {
  seq: number
  id: string
  type: string
  data: unknown
}) => ({
  id,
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
  eventIds: {
    'wake:100:handled': 100,
    'helper-finished:batch-1': 200,
    'helper-finished:batch-2': 300,
  },
  sessions: {},
}) as unknown as TitanState

const started = ({
  seq,
  batch,
  seqs,
}: {
  seq: number
  batch: string
  seqs: number[]
}) => event({
  seq,
  id: `helper-started:${batch}`,
  type: 'titan.helper-started',
  data: {
    id: batch,
    tasks: [
      'closed',
      'shown',
      'open',
    ],
    prompt: '',
    seqs,
  },
})

const finished = ({
  seq,
  batch,
  tasks,
  status,
}: {
  seq: number
  batch: string
  tasks: string[]
  status: string
}) => event({
  seq,
  id: `helper-finished:${batch}`,
  type: 'titan.helper-finished',
  data: {
    batch,
    outcomes: tasks.map(task => ({
      task,
      status,
      summary: `${task} ${status} in ${batch}`,
    })),
  },
})

const summaries = ({ state }: { state: TitanState }) => state.helper!.outcomes
  .map(outcome => outcome.summary)

test(
  'a handled update leaves the state once the wake cursor passes it',
  () => {
    const state = freshState()

    for (const item of [
      started({
        seq: 150,
        batch: 'batch-1',
        seqs: [
          50,
          120,
          130,
        ],
      }),
      finished({
        seq: 200,
        batch: 'batch-1',
        tasks: ['open'],
        status: 'still_waiting',
      }),
    ]) {
      applyHelper({
        state,
        event: item,
      })
    }

    expect(state.helper!.handled).toEqual([
      120,
      130,
    ])
  },
)

test(
  'a closed hidden card keeps an outcome only while Titan has to be offered it, and an open card keeps its latest still waiting',
  () => {
    const state = freshState()

    const apply = ({ items }: { items: TitanEvent[] }) => {
      for (const item of items) {
        applyHelper({
          state,
          event: item,
        })
      }
    }

    apply({
      items: [
        started({
          seq: 150,
          batch: 'batch-1',
          seqs: [120],
        }),
        finished({
          seq: 200,
          batch: 'batch-1',
          tasks: [
            'closed',
            'shown',
            'open',
          ],
          status: 'handled',
        }),
      ],
    })
    expect(summaries({ state })).toEqual([
      'closed handled in batch-1',
      'shown handled in batch-1',
      'open handled in batch-1',
    ])
    state.processedUpdates = { 'record:helper-finished:batch-1:closed': true }
    apply({
      items: [
        started({
          seq: 250,
          batch: 'batch-2',
          seqs: [240],
        }),
        finished({
          seq: 300,
          batch: 'batch-2',
          tasks: [
            'closed',
            'shown',
            'open',
          ],
          status: 'still_waiting',
        }),
      ],
    })
    expect(summaries({ state })).toEqual([
      'shown handled in batch-1',
      'open handled in batch-1',
      'shown still_waiting in batch-2',
      'open still_waiting in batch-2',
    ])
  },
)

test(
  'an outcome saved before records were stored is matched to Titan\'s processed list by its event id',
  () => {
    const state = freshState()
    state.processedUpdates = { 'record:helper-finished:batch-1:closed': true }
    state.helper = {
      runs: {},
      handled: [],
      wakes: [],
      outcomes: [
        {
          task: 'closed',
          status: 'handled',
          summary: 'old processed',
          seq: 200,
        },
        {
          task: 'closed',
          status: 'handled',
          summary: 'old owed',
          seq: 300,
        },
      ],
    }
    applyHelper({
      state,
      event: started({
        seq: 400,
        batch: 'batch-3',
        seqs: [],
      }),
    })
    expect(summaries({ state })).toEqual(['old owed'])
  },
)

test(
  'replaying the same events gives the same helper state and offers no old outcome to Titan again',
  () => {
    const run = () => {
      const state = freshState()
      state.processedUpdates = { 'record:helper-finished:batch-1:closed': true }

      for (const item of [
        started({
          seq: 150,
          batch: 'batch-1',
          seqs: [120],
        }),
        finished({
          seq: 200,
          batch: 'batch-1',
          tasks: [
            'closed',
            'open',
          ],
          status: 'handled',
        }),
        event({
          seq: 210,
          id: 'helper-acknowledged:1',
          type: 'titan.helper-acknowledged',
          data: {
            batches: ['batch-1'],
            through: 200,
          },
        }),
      ]) {
        applyHelper({
          state,
          event: item,
        })
      }

      return state.helper!
    }

    const live = run()
    expect(run()).toEqual(live)
    expect(live.outcomes.map(outcome => outcome.task)).toEqual(['open'])
    const offered = live.outcomes.filter(
      outcome => needsMain({ outcome }) && outcome.seq > (live.delivered ?? 0),
    )
    expect(offered).toEqual([])
  },
)
