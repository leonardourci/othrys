import { log } from '#core/diagnostics.ts'
import { nativeHome } from '#core/native-home.ts'
import { loadTitan } from '#core/store.ts'
import { sendReply } from '#workers/reply.ts'
import { taskFolderIn } from '#store/task-index.ts'
import { titanDir } from '#core/home-migration.ts'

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

    const state = loadTitan({ titanId }).state

    for (const id of [
      task,
      ...moved.carried,
    ]) {
      const session = state.cards[id]?.sessionIds?.[0]

      if (!session) {
        continue
      }

      await sendReply({
        titanId,
        request: {
          card: id,
          expectedSession: session,
          text: `The task's project is now ${project ?? 'none'}. Read state.md, task.log and brief.md in ${JSON.stringify(id === task ? moved.to : taskFolderIn({
            titanDir: titanDir({ titanId }),
            task: id,
          }))}. Keep reporting through your existing worker.log path.`,
          actor: 'othrys',
          id: id === task ? `${eventId}:folder` : `${eventId}:folder:${id}`,
        },
      })
    }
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
