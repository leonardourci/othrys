import { readMemory } from './files.ts'

export const BLOCK_START = /(?=^[-*] |^#{1,6} )/m
const MARKER = /[ \t]*<!--([ap]):(\d{4}-\d{2}-\d{2})(?:\/(\d+))?-->\s*$/
const LINE_MARKERS = /[ \t]*<!--[ap]:\d{4}-\d{2}-\d{2}(?:\/\d+)?-->[ \t]*$/gm

type Tier = 'a' | 'p'

export interface NoteMarker {
  tier: Tier
  date: string
  passes: number
}

// KEEP: A marker on a later line may belong to only a part of the note, so such a note counts as permanent.
const ONE_LINE_NOTE = /^[-*] [^\n]*\s*$/

export function noteMarker({ block }: { block: string }): NoteMarker | undefined {
  const [
    , tier,
    date,
    passes,
  ] = ONE_LINE_NOTE.test(block) ? MARKER.exec(block) ?? [] : []

  return tier && date ? {
    tier: tier as Tier,
    date,
    passes: Number(passes ?? 0),
  } : undefined
}

export function withMarker({
  block,
  marker: {
    tier,
    date,
    passes,
  },
}: {
  block: string
  marker: NoteMarker
}): string {
  const end = /\n*$/.exec(block)![0]

  return `${block.replace(
    MARKER,
    '',
  )} <!--${tier}:${date}${passes ? `/${passes}` : ''}-->${end}`
}

export const withoutMarkers = ({ text }: { text: string }) => text.replace(
  LINE_MARKERS,
  '',
)

// KEEP: Every pass rewrites the pass counts, so a marker in the supplied text would send each dated note again.
export const readNotes = ({ file }: { file: string }) => withoutMarkers({
  text: readMemory({ file }),
})
