import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { TitanError } from './errors.ts'
import { privateDir, replaceFile } from './storage.ts'

const STAMP = '\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.\\d{3}Z'
const MEMORY_COPY = new RegExp(`^memory-files-${STAMP}$`)
const SESSION_COPY = new RegExp(`^save-session-turns-${STAMP}$`)
const RECEIPT = z.object({
  v: z.literal(1),
  identity: z.string(),
  kind: z.enum([
    'format',
    'titans',
    'memory-archive',
    'memory-files',
    'session-turns',
  ]),
})
type BackupKind = z.infer<typeof RECEIPT>['kind']

export interface BackupEntry {
  name: string
  identity: string
  kind?: BackupKind
}

export const backupReceiptPath = ({
  home,
  name,
}: {
  home: string
  name: string
}) => join(
  home,
  'runtime',
  'backup-provenance',
  `${name}.json`,
)

export function backupIdentity({ path }: { path: string }): string | undefined {
  const stat = lstatSync(
    path,
    { throwIfNoEntry: false },
  )

  if (!stat || stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) {
    return undefined
  }

  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.mtimeMs}:${stat.size}`
}

export function recordBackup({
  home,
  path,
  kind,
}: {
  home: string
  path: string
  kind: BackupKind
}): void {
  const directory = join(
    resolve(home),
    'backups',
  )
  const identity = backupIdentity({ path })

  if (dirname(resolve(path)) !== directory || lstatSync(directory).isSymbolicLink() || !identity) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'An Othrys backup must be a plain file or folder directly in backups/.',
    })
  }

  const receipt = backupReceiptPath({
    home,
    name: basename(path),
  })
  privateDir({ dir: dirname(receipt) })
  replaceFile({
    path: receipt,
    text: JSON.stringify({
      v: 1,
      identity,
      kind,
    }),
  })
}

const plainDirectory = ({ path }: { path: string }) => lstatSync(
  path,
  { throwIfNoEntry: false },
)?.isDirectory() === true
const plainFile = ({ path }: { path: string }) => lstatSync(
  path,
  { throwIfNoEntry: false },
)?.isFile() === true

function migrationCopy({
  path,
  folders,
}: {
  path: string
  folders: string[]
}): boolean {
  const names = readdirSync(path)

  if (!names.length || names.some(name => !folders.includes(name) || !plainDirectory({
    path: join(
      path,
      name,
    ),
  }))) {
    return false
  }

  const titans = join(
    path,
    'titans',
  )

  if (names.includes('titans')) {
    return readdirSync(titans).some(name => plainDirectory({
      path: join(
        titans,
        name,
      ),
    })
      && plainFile({
        path: join(
          titans,
          name,
          'titan.log',
        ),
      }))
  }

  return folders.includes('owner') && names.includes('owner')
}

function legacyKind({
  path,
  name,
}: {
  path: string
  name: string
}): BackupKind | undefined {
  if (plainDirectory({ path })) {
    if (SESSION_COPY.test(name) && migrationCopy({
      path,
      folders: ['titans'],
    })) {
      return 'session-turns'
    }

    if (MEMORY_COPY.test(name) && migrationCopy({
      path,
      folders: [
        'owner',
        'projects',
        'titans',
      ],
    })) {
      return 'memory-files'
    }

    const about = join(
      path,
      'ABOUT-THIS-COPY.md',
    )

    if (name === 'before-format-2' && plainFile({ path: about })
      && readFileSync(
        about,
        'utf8',
      ).startsWith('# This home before Othrys 0.6.0 changed it\n\nOthrys saved this copy')) {
      return 'format'
    }

    return undefined
  }

  if (name !== 'before-titans.json' || !plainFile({ path })) {
    return undefined
  }

  const bundle = z.object({
    othrys: z.string().min(1),
    settings: z.record(
      z.string(),
      z.unknown(),
    ),
    memory: z.record(
      z.string(),
      z.string(),
    ),
  }).safeParse(JSON.parse(readFileSync(
    path,
    'utf8',
  )))

  return bundle.success ? 'titans' : undefined
}

export function listBackups({ home }: { home: string }): BackupEntry[] {
  const directory = join(
    home,
    'backups',
  )
  const stat = lstatSync(
    directory,
    { throwIfNoEntry: false },
  )

  if (!stat) {
    return []
  }

  if (!stat.isDirectory()) {
    return [
      {
        name: '.',
        identity: '',
      },
    ]
  }

  return readdirSync(directory).sort()
    .map(name => {
      const path = join(
        directory,
        name,
      )
      const identity = backupIdentity({ path }) ?? ''
      const entry: BackupEntry = {
        name,
        identity,
      }

      if (!identity) {
        return entry
      }

      try {
        const receipt = backupReceiptPath({
          home,
          name,
        })

        if (plainFile({ path: receipt })) {
          const saved = RECEIPT.parse(JSON.parse(readFileSync(
            receipt,
            'utf8',
          )))

          return saved.identity === identity ? {
            ...entry,
            kind: saved.kind,
          } : entry
        }

        return {
          ...entry,
          kind: legacyKind({
            path,
            name,
          }),
        }
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof z.ZodError) {
          return entry
        }

        throw error
      }
    })
}
