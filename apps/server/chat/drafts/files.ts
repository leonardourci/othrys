import { log } from '#diagnostics/diagnostics.ts'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { titanDir } from '#store/home-migration.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { draftValue, newerDraft, type ComposerDraft } from './model.ts'

const MAX_DRAFT_FILENAME_LENGTH = 255
const DRAFT_EXTENSION = '.json'

export const draftsDir = ({ titanId }: { titanId: string }) => join(
  titanDir({ titanId }),
  'drafts',
)

function draftPath({
  titanId,
  chat,
}: {
  titanId: string
  chat: string
}) {
  if (!/^[a-zA-Z0-9:$._-]{1,200}$/.test(chat) || chat.startsWith('.')) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid draft chat',
    })
  }

  const filename = `${encodeURIComponent(chat)}${DRAFT_EXTENSION}`

  if (filename.length > MAX_DRAFT_FILENAME_LENGTH) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Draft filename is too long',
    })
  }

  return join(
    draftsDir({ titanId }),
    filename,
  )
}

function logUnreadDraft({
  titanId,
  name,
  error,
}: {
  titanId: string
  name: string
  error: unknown
}) {
  log({
    level: 'error',
    operation: 'draft.read',
    titanId,
    name,
    error,
  })
}

function readDraft({
  titanId,
  path,
}: {
  titanId: string
  path: string
}): ComposerDraft | undefined {
  const text = readFileSync(
    path,
    'utf8',
  )

  try {
    const draft = draftValue({ value: JSON.parse(text) as unknown })

    if (!draft) {
      throw new Error('Invalid composer draft file')
    }

    return draft
  } catch (error) {
    logUnreadDraft({
      titanId,
      name: basename(path),
      error,
    })

    return undefined
  }
}

export function readDrafts({ titanId }: { titanId: string }): Record<string, ComposerDraft> {
  const dir = draftsDir({ titanId })
  privateDir({ dir })

  const drafts: Record<string, ComposerDraft> = Object.create(null)

  for (const entry of readdirSync(
    dir,
    { withFileTypes: true },
  )) {
    if (!entry.isFile() || !entry.name.endsWith(DRAFT_EXTENSION)) {
      continue
    }

    try {
      const chat = decodeURIComponent(entry.name.slice(
        0,
        -DRAFT_EXTENSION.length,
      ))
      const path = draftPath({
        titanId,
        chat,
      })

      const entryPath = join(
        dir,
        entry.name,
      )

      if (path !== entryPath) {
        continue
      }

      const draft = readDraft({
        titanId,
        path,
      })

      if (draft) {
        drafts[chat] = draft
      }
    } catch (error) {
      logUnreadDraft({
        titanId,
        name: entry.name,
        error,
      })
    }
  }

  return drafts
}

export function saveDraft({
  titanId,
  chat,
  draft: value,
}: {
  titanId: string
  chat: string
  draft: unknown
}) {
  const path = draftPath({
    titanId,
    chat,
  })

  const draft = draftValue({ value })

  if (!draft) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid composer draft',
    })
  }

  privateDir({ dir: draftsDir({ titanId }) })
  const file = lstatSync(
    path,
    { throwIfNoEntry: false },
  )
  const current = file?.isFile()
    ? readDraft({
      titanId,
      path,
    })
    : undefined

  if (current && !newerDraft({
    incoming: draft,
    current,
  })) {
    return {
      draft: current,
      written: false,
    }
  }

  replaceFile({
    path,
    text: JSON.stringify(draft),
  })

  return {
    draft,
    written: true,
  }
}
