import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'

interface RestartNotice {
  at: string
  tasksByTitan: Record<string, string[]>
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
  if (!Object.keys(notice.tasksByTitan).length) {
    dropRestartNotice()

    return
  }

  privateDir({ dir: dirname(noticeFile()) })
  replaceFile({
    path: noticeFile(),
    text: JSON.stringify(notice),
  })
}

function readRestartNotice() {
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

  return notice
}

export function restartNoticeForTitan({ titanId }: { titanId: string }) {
  const notice = readRestartNotice()
  const tasks = notice?.tasksByTitan[titanId]

  if (notice && Array.isArray(tasks)) {
    return {
      at: notice.at,
      tasks,
    }
  }
}

export function clearTitanRestartNotice({
  titanId,
  at,
}: {
  titanId: string
  at: string
}) {
  const notice = readRestartNotice()

  if (notice?.at === at) {
    delete notice.tasksByTitan[titanId]
    saveRestartNotice({ notice })
  }
}

export const restartNoticeText = ({ at }: { at: string }) => `Othrys restarted at ${at.slice(
  11,
  16,
)} UTC for an upgrade and stopped your background jobs; restart any that should still be running (for example a foreground listener), otherwise do nothing.`
