import { log } from '#core/diagnostics.ts'
import { nativeHome } from '#core/native-home.ts'
import { loadTitan } from '#core/store.ts'
import { sendReply } from '#workers/reply.ts'

export async function followProjectChange({
  titanId,
  task,
  project,
  eventId,
}: {
  titanId: string
  task: string
  project?: string
  eventId: string
}): Promise<void> {
  try {
    const moved = nativeHome().relocateTask({
      task,
      project,
    })

    if (!moved) {
      return
    }

    const session = loadTitan({ titanId }).state.cards[task]?.sessionIds?.[0]

    if (!session) {
      return
    }

    await sendReply({
      titanId,
      request: {
        card: task,
        expectedSession: session,
        text: `The task's project is now ${project ?? 'none'}. Read state.md, task.log and brief.md in ${JSON.stringify(moved.to)}. Keep reporting through your existing worker.log path.`,
        actor: 'othrys',
        id: `${eventId}:folder`,
      },
    })
  } catch (error) {
    log({
      level: 'error',
      operation: 'task.relocate',
      titanId,
      taskId: task,
      error,
    })
  }
}
