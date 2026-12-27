import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import { githubApi } from '#github/api.ts'
import { fieldsOf, textOf } from './json-fields.ts'

const REPOSITORY = 'leonardourci/deslop'
const VERSION = /(?:^|[^\d.])(\d+\.\d+\.\d+)(?!\d)/
const ASK_AGAIN_MS = 60 * 60_000
const ASK_AGAIN_AFTER_FAILURE_MS = 60_000

let newest: {
  version?: string
  askAgainAt: number
} | undefined

const versionIn = ({ text = '' }: { text?: string }) => VERSION.exec(text)?.[1]

export const packageUrl = ({ version }: { version: string }) =>
  `https://github.com/${REPOSITORY}/releases/download/v${version}/deslop.tgz`

export async function newestVersion(): Promise<string | undefined> {
  if (newest && Date.now() < newest.askAgainAt) {
    return newest.version
  }

  let answered: string | undefined

  try {
    const release = await githubApi({ args: [`/repos/${REPOSITORY}/releases/latest`] })
    const tag = textOf({ value: fieldsOf({ value: release }).tag_name })
    answered = versionIn({ text: tag })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'deslop.release',
      error,
    })
  }

  newest = {
    version: answered ?? newest?.version,
    askAgainAt: Date.now() + (answered ? ASK_AGAIN_MS : ASK_AGAIN_AFTER_FAILURE_MS),
  }

  return newest.version
}

function packageFields({ path }: { path: string }) {
  try {
    return fieldsOf({
      value: JSON.parse(readFileSync(
        join(
          path,
          'package.json',
        ),
        'utf8',
      )),
    })
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'

    if (missing || error instanceof SyntaxError) {
      return {}
    }

    throw error
  }
}

export function projectVersion({ path }: { path: string }): string | undefined {
  const fields = packageFields({ path })
  const wanted = {
    ...fieldsOf({ value: fields.dependencies }),
    ...fieldsOf({ value: fields.devDependencies }),
  }.deslop
  const own = fields.name === 'deslop' ? fields.version : undefined

  return versionIn({ text: textOf({ value: own ?? wanted }) })
}

export function olderThan({
  version,
  newest,
}: {
  version: string
  newest: string
}): boolean {
  return version.localeCompare(
    newest,
    'en',
    { numeric: true },
  ) < 0
}
