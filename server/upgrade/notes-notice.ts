import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'

// The release an upgrade restarts into, and the Titans that have already handled its For agents notes.
interface NotesNotice {
  version: string
  done: string[]
}

const noticeFile = () => join(
  othrysHome(),
  'runtime',
  'upgrade-notes.json',
)

const write = ({ notice }: { notice: NotesNotice }) => {
  privateDir({ dir: dirname(noticeFile()) })
  replaceFile({
    path: noticeFile(),
    text: JSON.stringify(notice),
  })
}

export const saveNotesNotice = ({ version }: { version: string }) => write({
  notice: {
    version,
    done: [],
  },
})

export const dropNotesNotice = () => rmSync(
  noticeFile(),
  { force: true },
)

function readNotice(): NotesNotice | undefined {
  try {
    return JSON.parse(readFileSync(
      noticeFile(),
      'utf8',
    ))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

export function notesVersionFor({ titanId }: { titanId: string }): string | undefined {
  const notice = readNotice()

  return notice && !notice.done.includes(titanId) ? notice.version : undefined
}

export function notesHandled({ titanId }: { titanId: string }) {
  const notice = readNotice()

  if (notice && !notice.done.includes(titanId)) {
    write({
      notice: {
        ...notice,
        done: [
          ...notice.done,
          titanId,
        ],
      },
    })
  }
}
