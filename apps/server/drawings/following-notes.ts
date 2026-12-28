import type { TitanState } from '#store/model.ts'
import { savedNotes } from '#chat/saved-notes.ts'
import { readDrawing } from './files.ts'
import { othrysHome } from '#store/paths.ts'
import type { SavedNote } from '#chat/note-reference.ts'

const PREFIX = '<!--othrys-after-notes:'
const END = '-->\n'

export function packNoteReferences({
  html,
  ids,
}: {
  html: string
  ids: string[]
}): string {
  const encoded = JSON.stringify([...new Set(ids)].sort())
    .replaceAll(
      '<',
      '\\u003c',
    )
    .replaceAll(
      '>',
      '\\u003e',
    )
    .replaceAll(
      '--',
      '\\u002d\\u002d',
    )

  return `${PREFIX}${encoded}${END}${html}`
}

export function withoutNoteReferences({ html }: { html: string }): string {
  const end = html.startsWith(PREFIX) ? html.indexOf(
    END,
    PREFIX.length,
  ) : -1

  return end < 0 ? html : html.slice(end + END.length)
}

export function packedNoteReferences({ html }: { html: string }): string[] {
  if (!html.startsWith(PREFIX)) {
    return []
  }

  const end = html.indexOf(
    END,
    PREFIX.length,
  )

  if (end < 0) {
    return []
  }

  try {
    const parsed: unknown = JSON.parse(html.slice(
      PREFIX.length,
      end,
    ))

    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch (error) {
    if (error instanceof SyntaxError) {
      return []
    }

    throw error
  }
}

export function drawingNotes({
  titanId,
  task,
  name,
  state,
  ids,
  onlyDelivered,
}: {
  titanId: string
  task: string
  name: string
  state: TitanState
  ids?: string[]
  onlyDelivered?: boolean
}): SavedNote[] {
  const versions = new Set(state.cards[task]?.drawings?.find(drawing => drawing.name === name)
    ?.versions.map(version => version.number) ?? [])

  return savedNotes({
    titanId,
    card: task,
    state,
    ids,
    onlyDelivered,
  })
    .filter(note => note.drawing?.name === name && versions.has(note.drawing.version))
}

export function followingDrawingNotes({
  titanId,
  task,
  name,
  number,
  state,
}: {
  titanId: string
  task: string
  name: string
  number: number
  state: TitanState
}): SavedNote[] {
  const version = state.cards[task]?.drawings?.find(drawing => drawing.name === name)
    ?.versions.find(version => version.number === number)

  if (!version) {
    return []
  }

  const html = readDrawing({
    home: othrysHome(),
    place: {
      titan: titanId,
      task,
      name,
      digest: version.digest,
    },
  })?.toString('utf8')

  return html === undefined ? [] : drawingNotes({
    titanId,
    task,
    name,
    state,
    ids: packedNoteReferences({ html }),
  })
}
