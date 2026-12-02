import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'

// The tasks, by Titan, whose agent reported background jobs still running when an upgrade restarted the server.
// Only the server's memory knows that, so it is saved just before the restart for the next server to read.
interface RestartNotice {
  at: string
  tasks: Record<string, string[]>
}

const noticeFile = () => join(
  othrysHome(),
  'runtime',
  'upgrade-restart.json',
)

export const dropRestartNotice = () => rmSync(
  noticeFile(),
  { force: true },
)

export const saveRestartNotice = ({ notice }: { notice: RestartNotice }) => {
  if (!Object.keys(notice.tasks).length) {
    dropRestartNotice()

    return
  }

  privateDir({ dir: dirname(noticeFile()) })
  replaceFile({
    path: noticeFile(),
    text: JSON.stringify(notice),
  })
}

// This Titan's tasks to tell, taken once, and when the restart happened.
export function takeRestartNotice({ titanId }: { titanId: string }) {
  let notice: RestartNotice

  try {
    notice = JSON.parse(readFileSync(
      noticeFile(),
      'utf8',
    ))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }

  const tasks = notice.tasks[titanId]

  if (!tasks) {
    return undefined
  }

  delete notice.tasks[titanId]
  saveRestartNotice({ notice })

  return {
    at: notice.at,
    tasks,
  }
}

export const restartNoticeText = ({ at }: { at: string }) => `Othrys restarted at ${at.slice(
  11,
  16,
)} UTC for an upgrade and stopped your background jobs; restart any that should still be running (for example your Lavish poll), otherwise do nothing.`
