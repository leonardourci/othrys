import { integer, type Output } from '#cli/cli-support.ts'
import { TitanError } from '#store/errors.ts'
import { CHAT_KINDS, type ChatKind, type ChatLine } from './log.ts'
import { expandChat, readChat } from './log-read.ts'
import { loadTitan } from '#store/store.ts'
import { milestoneLabels } from './chat-messages.ts'

const lineText = ({ line }: { line: ChatLine }) =>
  `${line.n} ${line.at} ${line.kind}${line.sender ? ` via ${line.sender}` : ''} ${line.text.replaceAll(
    /\r\n?|\n/g,
    ' ',
  )}${line.full ? ` [full: ${line.full}]` : ''}`

function kindsOf({ value }: { value: string | boolean | undefined }): ChatKind[] | undefined {
  if (value === undefined) {
    return undefined
  }

  const kinds = String(value).split(',')

  if (typeof value !== 'string' || kinds.some(kind => !CHAT_KINDS.includes(kind as ChatKind))) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `--kinds takes ${CHAT_KINDS.join(', ')}, comma separated`,
    })
  }

  return kinds as ChatKind[]
}

export function titanChat({
  values,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  titanId: string
}): Output {
  if (typeof values.expand === 'string') {
    return {
      text: expandChat({
        titanId,
        pointer: values.expand,
      }),
    }
  }

  const before = integer({
    value: values.before,
    flag: '--before',
  })
  const after = integer({
    value: values.after,
    flag: '--after',
  })

  if (before !== undefined && after !== undefined) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Use --before or --after, not both',
    })
  }

  const page = readChat({
    titanId,
    before,
    after,
    limit: integer({
      value: values.limit,
      flag: '--limit',
    }),
    kinds: kindsOf({ value: values.kinds }),
  })
  const help: string[] = []
  const labels = milestoneLabels({ messages: loadTitan({ titanId }).state.titanMessages ?? [] })

  if (page.older) {
    help.push(`Older: \`othrys titan chat --titan ${titanId} --before ${page.older}\``)
  }

  if (page.newer) {
    help.push(`Newer: \`othrys titan chat --titan ${titanId} --after ${page.newer}\``)
  }

  return {
    lines: page.lines.map(line => lineText({
      line: line.kind === 'milestone'
        ? {
          ...line,
          text: labels.get(line.id) ?? line.text,
        } : line,
    })),
    older: page.older,
    newer: page.newer,
    help,
  }
}
