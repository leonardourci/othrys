import { loadTitan } from '#store/store.ts'
import type { Titan } from './othrys.ts'

export const processAlarms = async ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => {
  const ids = (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
    .filter(note => note.task === task && note.wake?.kind === 'checks' && note.presented)
    .map(note => note.id)

  if (ids.length) {
    await titan.owner({
      args: [
        'titan',
        'processed',
        ...ids,
      ],
    })
  }
}
