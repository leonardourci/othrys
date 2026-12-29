export const WORKER_HEADING = '## For my workers'

const HEADING = /^(#{1,6})(?= )/
const FENCE = /^\s*(?:```|~~~)/
const SECTION_LEVEL = 2
const DEEPEST_LEVEL = 6

function readLines({ text }: { text: string }): {
  line: string
  level?: number
}[] {
  let inCode = false

  return text.split('\n').map(line => {
    if (FENCE.test(line)) {
      inCode = !inCode
    }

    return {
      line,
      level: inCode ? undefined : HEADING.exec(line)?.[1]!.length,
    }
  })
}

export function workerSection({ text }: { text: string }): string {
  let inSection = false

  return readLines({ text }).filter(({
    line,
    level,
  }) => {
    if (level !== undefined && level <= SECTION_LEVEL) {
      inSection = line.trimEnd() === WORKER_HEADING
    }

    return inSection
  })
    .map(({ line }) => line)
    .join('\n')
    .trimEnd()
}

export const headingsInsideSection = ({ text }: { text: string }): string => readLines({ text })
  .map(({
    line,
    level,
  }) => level === undefined ? line : line.replace(
    HEADING,
    '#'.repeat(Math.min(
      DEEPEST_LEVEL,
      level + SECTION_LEVEL,
    )),
  ))
  .join('\n')
