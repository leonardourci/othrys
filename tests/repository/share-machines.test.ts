// Runs for: scripts/ci/share-machines.ts
import { expect, test } from 'vitest'
import { mainWaits, planApprovals, type Jobs, type Run } from '../../scripts/ci/share-machines.ts'

const run = ({
  number,
  minute,
  ...changes
}: Partial<Run> & {
  number: number
  minute: number
}): Run => ({
  id: number * 10,
  node_id: `run-${number}`,
  name: 'Tests',
  event: 'pull_request',
  status: 'waiting',
  head_branch: `branch-${number}`,
  created_at: `2026-12-24T10:${String(minute).padStart(
    2,
    '0',
  )}:00Z`,
  head_repository: { full_name: 'leonardourci/othrys' },
  pull_requests: [
    {
      number,
      base: { ref: 'main' },
    },
  ],
  ...changes,
})
type Statuses = Record<number, Record<string, number>>

const jobs = ({ statuses }: { statuses: Statuses }): Jobs => new Map(Object.entries(statuses).map(([
  id,
  counts,
]) => [
  Number(id),
  Object.entries(counts).flatMap(([
    status,
    count,
  ]) => Array.from(
    { length: count },
    () => ({
      name: 'Tests part',
      status,
    }),
  )),
]))
const plan = ({
  waiting,
  statuses,
  first = [],
  holdForMain = false,
}: {
  waiting: Run[]
  statuses: Statuses
  first?: number[]
  holdForMain?: boolean
}) => planApprovals({
  waiting,
  jobs: jobs({ statuses }),
  first,
  holdForMain,
}).map(decision => `${decision.approve ? 'approve' : 'hold'} ${decision.pullRequest}: ${decision.reason}`)

test(
  'the oldest pull request into main goes first, and one that does not fit holds the ones behind it',
  () => {
    const waiting = [
      run({
        number: 3,
        minute: 3,
      }),
      run({
        number: 9,
        minute: 1,
        pull_requests: [
          {
            number: 9,
            base: { ref: 'branch-3' },
          },
        ],
      }),
      run({
        number: 1,
        minute: 2,
      }),
    ]
    const wanted = {
      10: { WAITING: 6 },
      30: { WAITING: 6 },
      90: { WAITING: 1 },
    }
    expect(plan({
      waiting,
      statuses: {
        ...wanted,
        500: { IN_PROGRESS: 10 },
      },
    })).toEqual([
      'approve 1: 6 machines',
      'hold 3: it needs 6 machines and 4 are free',
      'hold 9: #3 goes first (stacked on branch-3)',
    ])
    expect(plan({
      waiting,
      statuses: {
        ...wanted,
        500: { IN_PROGRESS: 2 },
      },
    })).toEqual([
      'approve 1: 6 machines',
      'approve 3: 6 machines',
      'approve 9: 1 machines (stacked on branch-3)',
    ])
  },
)

test(
  'named pull requests go before all others even without a free machine, and a fork is never approved',
  () => {
    expect(plan({
      waiting: [
        run({
          number: 1,
          minute: 1,
        }),
        run({
          number: 2,
          minute: 2,
        }),
        run({
          number: 4,
          minute: 0,
          head_repository: { full_name: 'somebody/othrys' },
        }),
      ],
      statuses: {
        10: { WAITING: 6 },
        20: { WAITING: 6 },
        40: { WAITING: 6 },
        500: { IN_PROGRESS: 20 },
      },
      first: [2],
    })).toEqual([
      'approve 2: 6 machines (named)',
      'hold 1: it needs 6 machines and 0 are free',
    ])
  },
)

test(
  'everything waits while main needs machines, and unclear machines let one run through per check',
  () => {
    const waiting = [
      run({
        number: 1,
        minute: 1,
      }),
      run({
        number: 2,
        minute: 2,
      }),
    ]
    const main = run({
      number: 7,
      minute: 0,
      event: 'push',
      head_branch: 'main',
      status: 'in_progress',
    })
    expect(mainWaits({
      runs: [main],
      jobs: jobs({ statuses: { 70: { QUEUED: 1 } } }),
    })).toBe(true)
    expect(mainWaits({
      runs: [main],
      jobs: jobs({ statuses: { 70: { IN_PROGRESS: 6 } } }),
    })).toBe(false)
    expect(plan({
      waiting,
      statuses: { 10: { WAITING: 1 } },
      holdForMain: true,
    })).toEqual([
      'hold 1: main waits for machines',
      'hold 2: main waits for machines',
    ])
    expect(plan({
      waiting,
      statuses: {},
    })).toEqual([
      'approve 1: machines unclear, one run per check',
      'hold 2: #1 goes first',
    ])
  },
)
