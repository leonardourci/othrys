import { memo, useEffect, useRef, type KeyboardEvent, type Ref } from 'react'

const TOKENS = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?/g
const LINE = 'block min-h-5 px-3 data-changed:bg-gold-wash data-wrong:bg-red/8'
const NUMBER = 'block h-5 px-2.5 text-right data-changed:text-ink data-changed:shadow-changed-line data-wrong:font-bold data-wrong:text-red'

const toneOf = ({ match }: { match: RegExpExecArray }) => {
  const [
    , text,
    colon,
  ] = match

  if (!text) {
    return 'text-gold'
  }

  return colon ? 'text-blue' : 'text-green'
}

const Line = memo(({
  text,
  note,
  wrong,
}: {
  text: string
  note?: string
  wrong?: string
}) => {
  const parts = []
  let end = 0

  for (const match of text.matchAll(TOKENS)) {
    const [
      token,
      quoted,
    ] = match
    const shown = quoted ?? token
    parts.push(
      text.slice(
        end,
        match.index,
      ),
      <span key={match.index} className={toneOf({ match })}>{shown}</span>,
    )
    end = match.index + shown.length
  }

  const comment = wrong ?? note

  return (
    <span className={LINE} data-changed={note && !wrong ? '' : undefined} data-wrong={wrong ? '' : undefined}>
      {parts}
      {text.slice(end)}
      {comment && <span className={`ml-6 font-sans text-meta ${wrong ? 'text-red' : 'text-muted'}`}>{comment}</span>}
    </span>
  )
})

export function JsonField({
  ref,
  label,
  lines,
  notes,
  mistakes,
  first,
  startAt,
  disabled,
  onChange,
  onKeyDown,
}: {
  ref?: Ref<HTMLTextAreaElement>
  label: string
  lines: string[]
  notes: Map<number, string>
  mistakes: Map<number, string>
  first: string
  startAt?: number
  disabled: boolean
  onChange({ text }: { text: string }): void
  onKeyDown?({ event }: { event: KeyboardEvent }): void
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(
    () => {
      if (startAt !== undefined) {
        box.current?.querySelectorAll('pre > span')[startAt]?.scrollIntoView({ block: 'center' })
      }
    },
    [],
  )

  return (
    <div ref={box} className="flex rounded-card border border-line bg-surface py-2 font-mono text-code leading-5">
      <div aria-hidden="true" className="shrink-0 border-r border-subtle text-muted select-none">
        {lines.map((
          _,
          index,
        ) => (
          <span
            key={index}
            className={NUMBER}
            data-changed={notes.has(index) && !mistakes.has(index) ? '' : undefined}
            data-wrong={mistakes.has(index) ? '' : undefined}
          >{index + 1}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1 overflow-x-auto">
        <div className="relative w-max min-w-full">
          <pre aria-hidden="true" className="m-0 font-mono text-code leading-5 whitespace-pre">
            {lines.map((
              line,
              index,
            ) => (
              <Line
                key={index}
                text={line}
                note={notes.get(index)}
                wrong={mistakes.get(index)}
              />
            ))}
          </pre>
          <textarea
            ref={ref}
            aria-label={label}
            aria-invalid={mistakes.size > 0}
            className="absolute inset-0 size-full resize-none overflow-hidden border-0 bg-transparent px-3 py-0 font-mono text-code leading-5 whitespace-pre text-transparent caret-ink outline-none"
            // KEEP: uncontrolled, so the browser's own undo takes back whole changes and not single letters.
            defaultValue={first}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={event => onChange({ text: event.currentTarget.value })}
            onKeyDown={event => onKeyDown?.({ event })}
          />
        </div>
      </div>
    </div>
  )
}
