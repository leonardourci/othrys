import { createHash } from 'node:crypto'
import { basename, dirname, extname } from 'node:path'
import { commit } from '#core/cli-support.ts'
import { base, type Meta } from '#core/command-meta.ts'
import { decided } from '#core/decision.ts'
import { localToken, readServer } from '#core/server-state.ts'
import { loadTitan } from '#core/store.ts'
import { othrysHome } from '#store/storage.ts'
import type { Card } from '#tasks/model.ts'
import { findCard } from '#tasks/push-rules.ts'
import { drawingAddress, saveDrawing } from './files.ts'
import { missingFrom, packPage } from './pack.ts'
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
  const html = await packPage({ page })
  const name = nameFromFileOrFolder({ page })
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
  const missing = missingFrom({
    html,
    page,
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
