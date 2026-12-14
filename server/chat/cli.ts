import { integer, type Output } from '#core/cli-support.ts'
import { TitanError } from '#store/errors.ts'
import { CHAT_KINDS, type ChatKind, type ChatLine } from './log.ts'
import { CHAT_PAGE, expandChat, readChat } from './read.ts'

const lineText = ({ line }: { line: ChatLine }) =>
  `${line.n} ${line.at} ${line.kind} ${line.text.replaceAll(
    '\n',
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
      message: `--kind takes ${CHAT_KINDS.join(', ')}, comma separated`,
    })
  }

  return kinds as ChatKind[]
}

// The one reader of a Titan's chat log, for the command and the page.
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
    }) ?? CHAT_PAGE,
    kinds: kindsOf({ value: values.kind }),
    text: typeof values.text === 'string' ? values.text : undefined,
  })
  const help: string[] = []

  if (page.older) {
    help.push(`Older: \`othrys titan chat --titan ${titanId} --before ${page.older}\``)
  }

  if (page.newer) {
    help.push(`Newer: \`othrys titan chat --titan ${titanId} --after ${page.newer}\``)
  }

  return {
    lines: page.lines.map(line => lineText({ line })),
    older: page.older,
    newer: page.newer,
    help,
  }
}
