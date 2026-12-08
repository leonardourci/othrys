import { log } from '#core/diagnostics.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanDir } from '#core/home-migration.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { newerDraft, validDraft, type ComposerDraft } from './model.ts'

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
    `${chat}.json`,
  )
}

export function readDrafts({ titanId }: { titanId: string }): Record<string, ComposerDraft> {
  const dir = draftsDir({ titanId })
  privateDir({ dir })

  const drafts: Record<string, ComposerDraft> = {}

  for (const entry of readdirSync(
    dir,
    { withFileTypes: true },
  )) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }

    try {
      const draft: unknown = JSON.parse(readFileSync(
        join(
          dir,
          entry.name,
        ),
        'utf8',
      ))

      if (!validDraft({ value: draft })) {
        throw new Error('Invalid composer draft file')
      }

      drafts[entry.name.slice(
        0,
        -5,
      )] = draft as ComposerDraft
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
  draft,
}: {
  titanId: string
  chat: string
  draft: ComposerDraft
}) {
  const path = draftPath({
    titanId,
    chat,
  })

  if (!validDraft({ value: draft })) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid composer draft',
    })
  }

  const current = readDrafts({ titanId })[chat]

  if (newerDraft({
    incoming: draft,
    current,
  })) {
    replaceFile({
      path,
      text: JSON.stringify(draft),
    })

    return draft
  }

  return current!
}
