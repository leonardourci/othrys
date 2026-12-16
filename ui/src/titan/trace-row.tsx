import { type ComponentProps, useContext, useState } from 'react'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { SentencePart } from './action-bubble.tsx'
import type { OthrysLookup } from './othrys-action.ts'
import { openedTool, progressLabel, type TraceRow } from './progress-rows.ts'
import { TraceTexts, useTraceTexts } from './trace-texts.ts'

export const roleLabel = ({
  role,
  assistantLabel = 'Agent',
}: {
  role: string
  assistantLabel?: string
}) => role === 'assistant' ? assistantLabel : role === 'user' ? 'You' : role

function TraceText({ ...props }: ComponentProps<'pre'>) {
  return <pre {...props} className="trace-text m-0 mt-1.5 max-h-100 max-w-full overflow-auto rounded-lg border border-line bg-raised p-2.5 font-mono text-code leading-(--chat-line) font-normal wrap-anywhere whitespace-pre-wrap not-italic" />
}

const TraceBlock = ({
  label,
  text,
}: {
  label: string
  text: string
}) => (
  <div className="trace-block mt-2 grid gap-1 [&_.trace-text]:mt-0" role="group" aria-label={label}>
    <span className="eyebrow">{label}</span>
    <TraceText>{text}</TraceText>
  </div>
)

export function ProgressTrace({
  row,
  open,
  lookup,
}: {
  row: TraceRow
  open: boolean
  lookup: OthrysLookup
}) {
  const [
    opened,
    setOpened,
  ] = useState(open)
  const label = progressLabel({
    row,
    lookup,
  })
  const tool = row.kind === 'tool' ? row : undefined
  const loaded = useTraceTexts({
    ids: tool?.texts,
    open: opened,
  })
  const shown = tool && loaded.texts ? openedTool({
    row: tool,
    texts: loaded.texts,
  }) : {}
  const readTraceTexts = useContext(TraceTexts)
  const copyContent = row.kind === 'tool' ? {
    write: async () => {
      const clipboard = navigator.clipboard

      if (!clipboard) {
        throw new Error('Clipboard is unavailable.')
      }

      const fallback = row.call?.tool ?? 'Tool output'

      if (loaded.texts || !readTraceTexts) {
        await clipboard.writeText(shown.input ?? shown.output ?? fallback)

        return
      }

      const pendingText = Promise.resolve().then(async () => {
        const texts = await readTraceTexts({ ids: row.texts })
        const {
          input,
          output,
        } = texts ? openedTool({
          row,
          texts,
        }) : {}

        return new Blob(
          [input ?? output ?? fallback],
          { type: 'text/plain' },
        )
      })
      const writeDuringClick = async () => clipboard.write([new ClipboardItem({ 'text/plain': pendingText })])
      await Promise.all([
        pendingText,
        writeDuringClick(),
      ])
    },
  } : { text: () => row.entry.text }
  const words = label.sentence.map((
    part,
    index,
  ) => <SentencePart key={index} part={part} />)
  const pending = tool && !loaded.texts && !loaded.error

  return (
    <details
      className="trace text-ui text-muted"
      data-expandable="true"
      data-progress-kind={row.kind}
      open={open}
      onToggle={event => setOpened(event.currentTarget.open)}
    >
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 px-0 py-1 [&_span]:min-w-0 [&_span]:overflow-hidden [&_span]:text-ellipsis [&_span]:whitespace-nowrap [&_span]:opacity-80 [&_strong]:shrink-0 [&_strong]:font-medium [&::-webkit-details-marker]:hidden [&:focus-within_.trace-copy]:opacity-100 [&:hover_.trace-copy]:opacity-100 [&>svg]:size-5 [&>svg]:rounded-full [&>svg]:bg-raised [&>svg]:p-0.75">
        <Icon name={label.icon} size={ICON_SIZE.inline} />
        <span className="trace-label">{words}</span>
        <CopyButton className="trace-copy ml-auto opacity-0 [@media(hover:none)]:opacity-100" label="Copy" {...copyContent} />
      </summary>
      {tool ? (
        <>
          {pending && <span className="trace-loading text-meta" role="status">Loading…</span>}
          {loaded.error && <span className="trace-failed text-meta text-red" role="alert">{loaded.error}</span>}
          {shown.input && <TraceBlock label="Input" text={shown.input} />}
          {shown.output && <TraceBlock label="Output" text={shown.output} />}
        </>
      ) : <TraceText>{row.entry.text}</TraceText>}
    </details>
  )
}
