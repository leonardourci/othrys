import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { replaceFile } from '#store/storage.ts'
import type { Meta } from '#cli/command-meta.ts'
import { hypnosDir } from './paths.ts'
import type { Night } from './model.ts'

export const OPENED_WARNING = 'Catch-up opened status could not be read; this night remains unread.'

const openedSchema = z.object({
  v: z.literal(1),
  nightId: z.uuid(),
  at: z.iso.datetime(),
  titanId: z.string(),
  eventId: z.string(),
}).strict()

const openedPath = ({ night }: { night: Night }) => join(
  hypnosDir(),
  night.folder,
  'catch-up.json',
)

export function readOpened({ night }: { night: Night }): {
  openedAt: string | null
  warnings: string[]
} {
  const path = openedPath({ night })

  if (!existsSync(path)) {
    return {
      openedAt: null,
      warnings: [],
    }
  }

  try {
    const opened = openedSchema.parse(JSON.parse(readFileSync(
      path,
      'utf8',
    )))

    if (opened.nightId !== night.id) {
      throw new Error('Catch-up receipt belongs to a different night')
    }

    return {
      openedAt: opened.at,
      warnings: [],
    }
  } catch {
    return {
      openedAt: null,
      warnings: [OPENED_WARNING],
    }
  }
}

export function markOpened({
  night,
  titanId,
  meta,
}: {
  night: Night
  titanId: string
  meta: Meta
}) {
  const previous = readOpened({ night })

  if (previous.openedAt) {
    return {
      ...previous,
      changed: false,
    }
  }

  const opened = {
    v: 1,
    nightId: night.id,
    at: meta.at,
    titanId,
    eventId: meta.id ?? randomUUID(),
  }
  replaceFile({
    path: openedPath({ night }),
    text: `${JSON.stringify(opened)}\n`,
  })

  return {
    openedAt: opened.at,
    warnings: [],
    changed: true,
  }
}
