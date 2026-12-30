import { drawingNotes, packNoteReferences } from './following-notes.ts'
import { createHash } from 'node:crypto'
import { basename, dirname, extname } from 'node:path'
import { commit } from '#cli/cli-support.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { decided } from '#store/decision.ts'
import { localToken, readServer } from '#app/server-state.ts'
import { loadTitan } from '#store/store.ts'
import { othrysHome } from '#store/storage.ts'
import type { Card } from '#tasks/model.ts'
import { findCard } from '#tasks/push-rules.ts'
import { drawingAddress, saveDrawing } from './files.ts'
import type { MadeFor } from './model.ts'
import { packDrawingPage } from './pack.ts'
import { showsNothing } from './shows-nothing.ts'

const TITLE = /<title>([^<]+)<\/title>/i
const DIGEST_LENGTH = 16
const NAME_LENGTH = 80

function nameFromFileOrFolder({ page }: { page: string }): string {
  const file = basename(
    page,
    extname(page),
  )
  const name = (file === 'index' ? basename(dirname(page)) : file).toLowerCase().replace(
    /[^\w-]+/g,
    '-',
  )

  return name.slice(
    0,
    NAME_LENGTH,
  )
}

const newestVersion = ({
  card,
  name,
}: {
  card: Card
  name: string
}) => card.drawings?.find(drawing => drawing.name === name)?.versions.at(-1)

export async function showDrawing({
  titanId,
  task,
  page,
  meta,
  afterNotes,
  description,
  onlyOn,
  onlyIn,
}: MadeFor & {
  titanId: string
  task: string
  page: string
  meta: Meta
  description?: string
  afterNotes?: string
}): Promise<Record<string, unknown>> {
  const { id } = findCard({
    state: loadTitan({ titanId }).state,
    ref: task,
  })
  const {
    html: packed,
    missing,
  } = await packDrawingPage({ page })
  const name = nameFromFileOrFolder({ page })
  const requested = [
    ...new Set((afterNotes ?? '').split(',').map(id => id.trim())
      .filter(Boolean)),
  ]
  const notes = drawingNotes({
    titanId,
    task: id,
    name,
    state: loadTitan({ titanId }).state,
    ids: requested,
  })
  const followed = notes.map(note => note.id)
  const ignored = requested.filter(id => !followed.includes(id))
  const html = afterNotes === undefined ? packed : packNoteReferences({
    html: packed,
    ids: followed,
  })
  const title = TITLE.exec(html)?.[1]?.trim() || name
  const digest = createHash('sha256').update(html)
    .digest('hex')
    .slice(
      0,
      DIGEST_LENGTH,
    )
  const place = {
    titan: titanId,
    task: id,
    name,
    digest,
  }
  saveDrawing({
    home: othrysHome(),
    place,
    html,
  })
  await commit({
    titanId,
    meta,
    intent: {
      type: 'task.drawing',
      card: id,
    },
    decide: ({
      state,
      meta,
    }) => {
      const card = findCard({
        state,
        ref: id,
      })
      const newest = newestVersion({
        card,
        name,
      })
      const known = card.drawings?.find(drawing => drawing.name === name)
      const requestedDescription = description?.trim()
      const summary = requestedDescription || known?.description || title
      const sameDescription = !requestedDescription || known?.description === requestedDescription

      const unchanged = newest?.digest === digest
        && newest.onlyOn === onlyOn
        && newest.onlyIn === onlyIn
        && sameDescription

      if (unchanged) {
        return { skipped: 'unchanged' }
      }

      return decided({
        state,
        meta,
        event: {
          ...base({
            state,
            meta,
            cardId: id,
          }),
          type: 'task.drawing',
          data: {
            name,
            title,
            description: summary,
            version: {
              number: (newest?.number ?? 0) + 1,
              digest,
              onlyOn,
              onlyIn,
            },
          },
        },
      })
    },
  })
  const shown = newestVersion({
    card: findCard({
      state: loadTitan({ titanId }).state,
      ref: id,
    }),
    name,
  })

  const isEmpty = await showsNothing({ html })
  const server = await readServer({ titanId })
  const address = drawingAddress({
    token: localToken(),
    place,
  })

  return {
    task: id,
    drawing: title,
    version: shown?.number,
    ...(afterNotes === undefined ? {} : { afterNotes: followed }),
    ...(ignored.length ? { ignoredNotes: ignored } : {}),
    address: server ? new URL(
      address,
      server.url,
    ).href : address,
    ...(missing.length ? { missing } : {}),
    ...(isEmpty ? { showsNothing: true } : {}),
  }
}
