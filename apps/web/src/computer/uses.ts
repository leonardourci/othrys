import type { ComputerUse } from '#computer/model.ts'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'

type Uses = Record<string, ComputerUse>

const ALL = 'computer'
const NONE: Uses = {}

const oneKey = ({ id }: { id: string }) => `${ALL}/${id}`

let received = NONE

// KEEP: Each task hears only of its own use, so a step of one agent redraws one card.
export function receiveComputer({ uses }: { uses: Uses }) {
  const ids = new Set([
    ...Object.keys(received),
    ...Object.keys(uses),
  ])
  received = uses
  receiveValue({
    key: ALL,
    value: uses,
  })

  for (const id of ids) {
    receiveValue({
      key: oneKey({ id }),
      value: uses[id],
    })
  }
}

export const useComputerUses = () => Object.values(useReceivedValue<Uses>({ key: ALL }) ?? NONE)

export const useComputerUse = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}) => useReceivedValue<ComputerUse>({ key: oneKey({ id: `${titanId}/${task}` }) })
