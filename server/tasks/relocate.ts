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
        text: `The task's project is now ${project ?? 'none'}, so its folder moved to ${JSON.stringify(moved.to)}. Read state.md, task.log and brief.md there from now on. Your worker.log path is unchanged, and a line you write to ${JSON.stringify(moved.from)}/worker.log is kept.`,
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
