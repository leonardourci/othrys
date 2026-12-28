import { othrysHome } from '#store/paths.ts'
import { indexedTaskOwner } from '#store/task-index.ts'
import { loadTitan } from '#store/store.ts'
import { findCard } from '#tasks/push-rules.ts'
import { ownerPolis } from '#memory/owner-polis.ts'
import { taskPolis } from '#poleis/poleis.service.ts'
import { TITAN_CARD } from '#titan/identity.ts'

export function reportSubject({
  titanId,
  task,
}: {
  titanId: string
  task?: string
}) {
  const owner = task && task !== TITAN_CARD ? indexedTaskOwner({
    home: othrysHome(),
    task,
  }) ?? titanId : titanId
  const { state } = loadTitan({ titanId: owner })
  const card = findCard({
    state,
    ref: task ?? TITAN_CARD,
  })

  return {
    titanId: owner,
    taskId: card.id,
    polis: card.id === TITAN_CARD ? ownerPolis({ state }) : taskPolis({
      titanId: owner,
      state,
      card,
      folder: card.agent?.cwd,
    }).polis,
  }
}
