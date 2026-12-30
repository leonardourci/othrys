import type { TitanState } from '#store/model.ts'
import { TitanError } from '#store/errors.ts'
import { localDate } from '#schedules/timing.ts'
import { archiveNotes, type ArchivedNote } from './archive.ts'
import { readMemory, saveMemory } from './files.ts'
import { homePath, memoryGroups, noteTokens, startFiles, type MemoryGroup } from './limits.ts'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { WORKERS_FILE } from './names.ts'
import { BLOCK_START, noteMarker, withMarker, withoutMarkers, type NoteMarker } from './notes.ts'

const UNUSED_PASSES = 10
const STALE_DAYS = {
  a: 30,
  p: 7,
}
const DAY_MS = 86_400_000
const QUOTE_LENGTH = 40
const SHORTEST_QUOTE = 20
const LIST_MARK = /^\s*(?:[-*+]|\d+\.)\s+/

interface DatedNote {
  file: string
  index: number
  marker: NoteMarker
}

const quotes = ({ text }: { text: string }) => withoutMarkers({ text }).split('\n')
  .filter(line => !line.startsWith('#'))
  .map(line => line.replace(
    LIST_MARK,
    '',
  ).slice(
    0,
    QUOTE_LENGTH,
  )
    .trim())
  .filter(quote => quote.length >= SHORTEST_QUOTE)

const ownerAsked = ({
  titanId,
  state,
  text,
  shared,
}: {
  titanId: string
  state: TitanState
  text: string
  shared: boolean
}) => {
  const quoted = quotes({ text })

  const quotesAsked = ({ cards }: { cards: TitanState['cards'] }) => Object.values(cards)
    .some(({ needsYou }) => needsYou && quoted.some(quote => needsYou.text.includes(quote)))

  if (quotesAsked({ cards: state.cards })) {
    return true
  }

  if (!shared) {
    return false
  }

  return titanIds().filter(id => id !== titanId)
    .some(id => quotesAsked({ cards: loadTitan({ titanId: id }).state.cards }))
}

function overLimit({
  group: {
    files,
    limit,
    setting,
  },
  tokens,
}: {
  group: MemoryGroup
  tokens: number
}): TitanError {
  const names = files.map(file => homePath({ file })).join(' and ')

  return new TitanError({
    code: 'CONFLICT',
    message: `${names} would still hold ${tokens} of ${limit} estimated tokens with every aging note archived, so this pass cannot finish`,
    help: [
      'Merge and shorten the notes, permanent ones too, or move one that matters in a single situation to a document and leave a line that points there; then finish again',
      `If they cannot get shorter, ask the owner on a card with othrys send --task <task> --to-owner: quote the start of each note in question word for word and offer to raise ${setting} in settings.json, trim them or move them; then finish again`,
    ],
  })
}

export function curateMemory({
  titanId,
  state,
  startedAt,
  supplied,
}: {
  titanId: string
  state: TitanState
  startedAt: string
  supplied: string[]
}): ArchivedNote[] {
  const today = localDate({ at: Date.now() })
  const startDay = localDate({ at: Date.parse(startedAt) })
  const groups = memoryGroups({
    titanId,
    state,
  })
  // KEEP: A pass counts only against notes its own session had, so a resting project and workers' rules age by date alone.
  const loaded = new Set([
    ...startFiles({ titanId }),
    ...supplied.filter(file => groups.some(group => group.files.includes(file))),
  ])
  const blocks = new Map(groups.flatMap(({ files }) => files).map(file => [
    file,
    readMemory({ file }).split(BLOCK_START),
  ]))
  const archived: ArchivedNote[] = []

  const dated = ({ files }: { files: Iterable<string> }): DatedNote[] => [...files].flatMap(file =>
    blocks.get(file)!.flatMap((
      block,
      index,
    ) => {
      const marker = noteMarker({ block })

      return marker ? [
        {
          file,
          index,
          marker,
        },
      ] : []
    }))

  const archive = ({
    note: {
      file,
      index,
    },
    why,
  }: {
    note: DatedNote
    why: string
  }) => {
    const lines = blocks.get(file)!
    const block = lines[index]!
    const text = block.trimEnd()
    archived.push({
      file,
      text,
      why,
    })
    lines[index] = block.slice(text.length).replace(
      /^[ \t]*\n/,
      '',
    )
  }

  for (const note of dated({
    files: [
      ...loaded,
      WORKERS_FILE,
    ],
  })) {
    const {
      tier,
      date,
    } = note.marker
    const used = date >= startDay
    const unusedPass = !used && loaded.has(note.file)
    const passes = used ? 0 : note.marker.passes + Number(unusedPass)
    const lines = blocks.get(note.file)!
    lines[note.index] = withMarker({
      block: lines[note.index]!,
      marker: {
        ...note.marker,
        passes,
      },
    })
    const days = Math.floor((Date.parse(today) - Date.parse(date)) / DAY_MS)

    if (passes >= UNUSED_PASSES) {
      archive({
        note,
        why: `unused for ${passes} passes`,
      })
    } else if (days >= STALE_DAYS[tier]) {
      archive({
        note,
        why: `unconfirmed for ${days} days`,
      })
    }
  }

  for (const group of groups) {
    const texts = () => group.files.map(file => blocks.get(file)!.join(''))
    const tokens = () => noteTokens({ texts: texts() })
    const aging = dated({ files: group.files }).filter(({ marker }) => marker.tier === 'a')
      .sort((
        left,
        right,
      ) => left.marker.date.localeCompare(right.marker.date)
        || right.marker.passes - left.marker.passes)

    for (const note of aging) {
      if (tokens() <= group.limit) {
        break
      }

      archive({
        note,
        why: 'oldest note over the limit',
      })
    }

    if (tokens() > group.limit && !ownerAsked({
      titanId,
      state,
      text: texts().join('\n'),
      shared: group.files.includes(WORKERS_FILE),
    })) {
      throw overLimit({
        group,
        tokens: tokens(),
      })
    }
  }

  // KEEP: The archive is written first, so a stop in between leaves a note in both places and never in none.
  archiveNotes({
    titanId,
    notes: archived,
    today,
  })

  for (const [
    file,
    lines,
  ] of blocks) {
    const text = lines.join('')

    if (text !== readMemory({ file })) {
      saveMemory({
        file,
        text,
      })
    }
  }

  return archived
}
