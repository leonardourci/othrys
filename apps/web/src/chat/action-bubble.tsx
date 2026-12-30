import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ColumnChip } from '#web-tasks/column-chip.tsx'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { columnLook } from '#web-tasks/view.ts'
import type { CurrentAction } from '#chat/calls.ts'
import { LiveLabel } from '#web-shared/ui/live-label.tsx'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'
import { currentLabel } from './action-label.ts'
import type { OthrysLookup,Segment } from './othrys-action.ts'

interface Shown {
  icon?: string
  sentence: Segment[]
  done: boolean
}

const shownKey = ({ value }: { value: Shown }) => {
  const words = value.sentence.map(part => typeof part === 'string' ? part : part.label)

  return `${value.icon}:${words.join('')}`
}

const ShownLabel = ({
  value,
  titleOnly = false,
}: {
  value: Shown
  titleOnly?: boolean
}) => (
  <>
    {value.icon && <Icon name={value.icon} size={ICON_SIZE.inline} />}
    <span className="action-text flex min-w-0 items-center gap-1 overflow-hidden">
      {value.sentence.map((
        part,
        index,
      ) => {
        const shown = titleOnly && typeof part !== 'string' ? part.label : part
        const className = typeof shown === 'string' ? 'action-words min-w-0 flex-initial truncate'
          : 'action-reference max-w-11/20 min-w-action-reference flex-reference max-phone:max-w-none max-phone:basis-0 [&_.button.task-reference]:inline-flex [&_.button.task-reference]:w-full [&_.button.task-reference]:min-w-0 [&_.button.task-reference]:items-center [&_.chip-icon]:shrink-0 [&_.task-reference_.reference]:m-0 [&_.task-reference_.reference]:inline-flex [&_.task-reference_.reference]:max-w-full [&_.task-reference_.reference]:min-w-0 [&_.task-reference_.reference]:items-center [&_.task-reference_.reference]:py-0 [&_.task-reference-space]:hidden [&_.task-reference-title]:min-w-0 [&_.task-reference-title]:truncate'

        return <span key={index} className={className}><SentencePart part={shown} /></span>
      })}
    </span>
  </>
)

const shownSentence = ({
  sentence,
  phone,
}: {
  sentence: Segment[]
  phone: boolean
}) => {
  if (!phone) {
    return sentence
  }

  const firstReference = sentence.findIndex(part => typeof part !== 'string')

  if (firstReference < 0) {
    return sentence
  }

  return sentence.slice(
    0,
    firstReference + 1,
  )
}

const idleLabel = ({ idle }: { idle?: string }): Shown | undefined => {
  if (idle === undefined) {
    return undefined
  }

  return {
    sentence: [idle],
    done: false,
  }
}

// A bubble after the running dots, or inline words inside a working card's pill, where idle shows until a call is known.
export function ActionBubble({
  action,
  since,
  lookup,
  look = 'bubble',
  idle,
  titleOnly = false,
}: {
  action?: CurrentAction
  since?: string | null
  lookup: OthrysLookup
  look?: 'bubble' | 'inline'
  idle?: string
  titleOnly?: boolean
}) {
  const label = currentLabel({
    action,
    since,
    lookup,
  })
  const done = !!action?.done
  const phone = phoneLayout({ width: useWorkspaceViewport().width })
  const value = label ? {
    ...label,
    sentence: shownSentence({
      sentence: label.sentence,
      phone,
    }),
    done,
  } : label

  if (titleOnly && (!action || action.done || action.thinking || !value)) {
    return null
  }

  return (
    <span
      className={look === 'inline' ? 'action-label inline-flex min-w-0'
        // eslint-disable-next-line no-restricted-syntax -- The live line of what an agent does, not a chip.
        : 'action-bubble inline-flex h-5.5 w-max max-w-action min-w-0 flex-initial items-center rounded-full border border-line bg-background px-2 py-0 font-medium text-ink empty:hidden [&_img]:text-muted [&_svg]:text-muted'}
    >
      <LiveLabel<Shown>
        value={value}
        fallback={idleLabel({ idle })}
        keyOf={shownKey}
        render={({ value: shown }) => <ShownLabel value={shown} titleOnly={titleOnly} />}
        dimmed={({ value: shown }) => shown.done}
      />
    </span>
  )
}

export function SentencePart({ part }: { part: Segment }) {
  if (typeof part === 'string') {
    return part
  }

  if ('column' in part) {
    return <ColumnChip {...columnLook()} label={part.label} />
  }

  return (
    // A click on the chip opens the task without folding the row.
    <span onClick={event => event.preventDefault()}>
      <TaskReference id={part.task}>{part.label}</TaskReference>
    </span>
  )
}
