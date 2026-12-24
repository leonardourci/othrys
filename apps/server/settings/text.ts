import { isNode, LineCounter, parseDocument } from 'yaml'
import type { Meta } from '#core/command-meta.ts'
import { recordProjectChanges } from '#projects/settings.ts'
import { replaceSettingsText, settingIssues, settingsFileText } from './file.ts'
import type { SettingIssue } from './schema-check.ts'

interface SettingMistake {
  line: number
  problem: string
}

const REPORTED_POSITION = / in JSON at position (\d+).*$/
const REPORTED_EXCERPT = /^(Unexpected token '(.+?)'), (\.\.\.)?"([\s\S]*?)"(?:\.\.\.)? is not valid JSON$/
const EXCERPT_LEAD = 10
const MISSING_SEPARATOR = /^Expected ','/

// V8 names the position in most messages, and otherwise quotes the text around the wrong character.
function reported({
  text,
  message,
}: {
  text: string
  message: string
}): {
  position: number
  problem: string
} {
  const position = REPORTED_POSITION.exec(message)?.[1]

  if (position) {
    return {
      position: Number(position),
      problem: message.replace(
        REPORTED_POSITION,
        '',
      ),
    }
  }

  const [
    , problem,
    token,
    lead,
    excerpt,
  ] = REPORTED_EXCERPT.exec(message) ?? []

  if (!problem || !token || !excerpt) {
    return {
      position: text.length,
      problem: message,
    }
  }

  return {
    position: text.indexOf(excerpt) + (lead ? EXCERPT_LEAD : excerpt.indexOf(token)),
    problem,
  }
}

function syntaxMistake({
  text,
  message,
}: {
  text: string
  message: string
}): SettingMistake {
  const {
    position,
    problem,
  } = reported({
    text,
    message,
  })
  const written = text.slice(
    0,
    position,
  )
  // A missing comma is noticed at the next word, and belongs behind the last one.
  const before = MISSING_SEPARATOR.test(problem) ? written.trimEnd() : written

  return {
    line: before.split('\n').length,
    problem,
  }
}

function issueLines({
  text,
  issues,
}: {
  text: string
  issues: SettingIssue[]
}): SettingMistake[] {
  const lineCounter = new LineCounter()
  const document = parseDocument(
    text,
    { lineCounter },
  )

  return issues.map(({
    path,
    problem,
  }) => {
    const nearest = path.map((
      _,
      index,
    ) => document.getIn(
      path.slice(
        0,
        path.length - index,
      ),
      true,
    )).find(isNode)
    const missing = path.length > 0 && !document.hasIn(path)

    return {
      line: lineCounter.linePos(nearest?.range?.[0] ?? 0).line,
      problem: missing ? `${path.at(-1)} ${problem}` : problem,
    }
  })
}

function mistakesIn({ text }: { text: string }): SettingMistake[] {
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch (error) {
    return [
      syntaxMistake({
        text,
        message: (error as Error).message,
      }),
    ]
  }

  return issueLines({
    text,
    issues: settingIssues({ value }),
  }).toSorted((
    a,
    b,
  ) => a.line - b.line)
}

export interface SettingsText {
  text: string
  revision: number
  mistakes: SettingMistake[]
}

export function readSettingsText(): SettingsText {
  const file = settingsFileText()

  return {
    ...file,
    mistakes: mistakesIn(file),
  }
}

export async function saveSettingsText({
  text,
  revision,
  meta,
}: {
  text: string
  revision: number
  meta: Pick<Meta, 'actor' | 'at' | 'id'>
}): Promise<SettingsText> {
  const mistakes = mistakesIn({ text })

  if (mistakes.length) {
    return {
      text,
      revision,
      mistakes,
    }
  }

  const saved = replaceSettingsText({
    text,
    revision,
    meta,
  })
  await recordProjectChanges({
    ...saved,
    meta,
  })

  return readSettingsText()
}
