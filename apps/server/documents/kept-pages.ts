import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'

const DAYS_KEPT = 30
const DAY_MS = 24 * 60 * 60_000

const folder = () => join(
  othrysHome(),
  'runtime',
  'document-pages',
)

const pageName = ({ page }: { page: string }) => createHash('sha256').update(page)
  .digest('hex')

const keptPath = ({
  page,
  version,
}: {
  page: string
  version: string
}) => join(
  folder(),
  `${pageName({ page })}.${version}.html`,
)

const remove = ({ name }: { name: string }) => rmSync(
  join(
    folder(),
    name,
  ),
  { force: true },
)

const keptNames = () => existsSync(folder()) ? readdirSync(folder()) : []

export function keptPage({
  ...kept
}: {
  page: string
  version: string
}): Buffer | undefined {
  const path = keptPath(kept)

  return existsSync(path) ? readFileSync(path) : undefined
}

export function keepPage({
  html,
  ...kept
}: {
  page: string
  version: string
  html: string
}): void {
  const older = keptNames().filter(name => name.startsWith(`${pageName(kept)}.`))
  privateDir({ dir: folder() })
  replaceFile({
    path: keptPath(kept),
    text: html,
  })

  for (const name of older) {
    if (name !== `${pageName(kept)}.${kept.version}.html`) {
      remove({ name })
    }
  }
}

export function clearOldPages(): void {
  for (const name of keptNames()) {
    const stat = statSync(
      join(
        folder(),
        name,
      ),
      { throwIfNoEntry: false },
    )

    if (stat && Date.now() - stat.mtimeMs > DAYS_KEPT * DAY_MS) {
      remove({ name })
    }
  }
}
