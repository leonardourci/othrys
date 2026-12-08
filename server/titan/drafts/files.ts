import { log } from '#core/diagnostics.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanDir } from '#core/home-migration.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { draftValue, newerDraft, type ComposerDraft } from './model.ts'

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

  return join(
    draftsDir({ titanId }),
    `${encodeURIComponent(chat)}.json`,
  )
}

export function readDrafts({ titanId }: { titanId: string }): Record<string, ComposerDraft> {
  const dir = draftsDir({ titanId })
  privateDir({ dir })

  const drafts: Record<string, ComposerDraft> = Object.create(null)

  for (const entry of readdirSync(
    dir,
    { withFileTypes: true },
  )) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }

    try {
      const value: unknown = JSON.parse(readFileSync(
        join(
          dir,
          entry.name,
        ),
        'utf8',
      ))

      const draft = draftValue({ value })

      if (!draft) {
        throw new Error('Invalid composer draft file')
      }

      const chat = decodeURIComponent(entry.name.slice(
        0,
        -5,
      ))
      drafts[chat] = draft
    } catch (error) {
      log({
        level: 'error',
        operation: 'draft.read',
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

  const current = readDrafts({ titanId })[chat]

  if (current && !newerDraft({
    incoming: draft,
    current,
  })) {
    return current
  }

  replaceFile({
    path,
    text: JSON.stringify(draft),
  })

  return draft
}
