import { drawingNotes, packedNoteReferences, packNoteReferences, withoutNoteReferences } from './following-notes.ts'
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
import { drawingAddress, readDrawing, saveDrawing } from './files.ts'
import { packDrawingPage } from './pack.ts'
import { tooWideOnPhone } from './too-wide.ts'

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

// A new version answers the notes an agent has read and no earlier version follows.
function withAnsweredNotes({
  titanId,
  task,
  name,
  page,
}: {
  titanId: string
  task: string
  name: string
  page: string
}): string {
  const { state } = loadTitan({ titanId })
  const versions = findCard({
    state,
    ref: task,
  }).drawings?.find(drawing => drawing.name === name)?.versions ?? []
  const shown = versions.map(({ digest }) => readDrawing({
    home: othrysHome(),
    place: {
      titan: titanId,
      task,
      name,
      digest,
    },
  })?.toString('utf8') ?? '')
  const newest = shown.at(-1)

  if (newest === undefined) {
    return page
  }

  // The same page shown again is no new version, whatever was noted on it meanwhile.
  if (withoutNoteReferences({ html: newest }) === page) {
    return newest
  }

  const followed = new Set(shown.flatMap(html => packedNoteReferences({ html })))
  const ids = drawingNotes({
    titanId,
    task,
    name,
    state,
    delivered: true,
  }).map(note => note.id)
    .filter(id => !followed.has(id))

  return ids.length ? packNoteReferences({
    html: page,
    ids,
  }) : page
}

export async function showDrawing({
  titanId,
  task,
  page,
  meta,
}: {
  titanId: string
  task: string
  page: string
  meta: Meta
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
  const html = withAnsweredNotes({
    titanId,
    task: id,
    name,
    page: packed,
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
      const newest = newestVersion({
        card: findCard({
          state,
          ref: id,
        }),
        name,
      })

      if (newest?.digest === digest) {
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
            version: {
              number: (newest?.number ?? 0) + 1,
              digest,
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

  const tooWide = await tooWideOnPhone({ html })
  const server = await readServer({ titanId })
  const address = drawingAddress({
    token: localToken(),
    place,
  })

  return {
    task: id,
    drawing: title,
    version: shown?.number,
    address: server ? new URL(
      address,
      server.url,
    ).href : address,
    ...(missing.length ? { missing } : {}),
    ...(tooWide.length ? { tooWide } : {}),
  }
}
