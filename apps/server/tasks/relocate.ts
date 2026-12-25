import { log } from '#diagnostics/diagnostics.ts'
import { nativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import { sendReply } from '#messages/reply.ts'

interface FolderNotice {
  titanId: string
  task: string
  id: string
  text: string
}

async function sendFolderNotice({ notice }: { notice: FolderNotice }): Promise<void> {
  try {
    const session = loadTitan({ titanId: notice.titanId }).state.cards[notice.task]?.sessionIds?.[0]

    if (!session) {
      return
    }

    await sendReply({
      titanId: notice.titanId,
      request: {
        card: notice.task,
        expectedSession: session,
        text: notice.text,
        actor: 'othrys',
        id: notice.id,
      },
    })
  } catch (error) {
    log({
      level: 'error',
      operation: 'task.relocate',
      titanId: notice.titanId,
      taskId: notice.task,
      error,
    })
  }
}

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

    for (const titan of new Set([
      titanId,
      ...moved.carried.map(carried => carried.titan),
    ])) {
      nativeHome().writeTaskStatesNow({ titan })
    }

    const projectName = project ?? 'none'
    const notices: FolderNotice[] = [
      {
        titanId,
        task,
        id: `${eventId}:folder`,
        text: `The task's project is now ${projectName}. Read state.md, task.log and brief.md in ${JSON.stringify(moved.to)}. Keep reporting through your existing worker.log path.`,
      },
      ...moved.carried.map(carried => ({
        titanId: carried.titan,
        task: carried.task,
        id: `${eventId}:folder:${carried.task}`,
        text: `The task's folder moved with task ${task}, whose project is now ${projectName}. Read state.md, task.log and brief.md in ${JSON.stringify(carried.dir)}. Keep reporting through your existing worker.log path.`,
      })),
    ]

    for (const notice of notices) {
      await sendFolderNotice({ notice })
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
