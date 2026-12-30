import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { log } from '#diagnostics/diagnostics.ts'
import { backupIdentity, backupReceiptPath, listBackups, recordBackup } from './backups.ts'
import { privateDir, replaceFile, syncDirectory } from './storage.ts'

const HEALTHY_WEEK_MS = 7 * 24 * 60 * 60_000
const RECORD = z.object({
  identity: z.string(),
  healthyMs: z.number().finite()
    .nonnegative(),
  removing: z.string().regex(/^\.othrys-removing-[a-f0-9-]{36}$/)
    .optional(),
})
const LEDGER = z.object({
  v: z.literal(1),
  starting: z.boolean(),
  failure: z.string().optional(),
  backups: z.record(
    z.string().regex(/^[^/\\.][^/\\]*$/),
    RECORD,
  ),
})
type Ledger = z.infer<typeof LEDGER>

const ledgerPath = ({ home }: { home: string }) => join(
  home,
  'runtime',
  'backup-retention.json',
)
const failurePath = ({ home }: { home: string }) => join(
  home,
  'runtime',
  'backup-failed-start',
)

export function recordFailedBackupStart({ home }: { home: string }): void {
  if (!existsSync(ledgerPath({ home }))) {
    return
  }

  try {
    privateDir({
      dir: join(
        home,
        'runtime',
      ),
    })
    replaceFile({
      path: failurePath({ home }),
      text: randomUUID(),
    })
  } catch (error) {
    log({
      operation: 'home.backup.retention',
      level: 'warn',
      error,
    })
  }
}

function failedStart({ home }: { home: string }): string | undefined {
  try {
    return readFileSync(
      failurePath({ home }),
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return undefined
  }
}

function readLedger({ home }: { home: string }): Ledger {
  try {
    return LEDGER.parse(JSON.parse(readFileSync(
      ledgerPath({ home }),
      'utf8',
    )))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return {
      v: 1,
      starting: false,
      backups: {},
    }
  }
}

const saveLedger = ({
  home,
  ledger,
}: {
  home: string
  ledger: Ledger
}) => {
  privateDir({
    dir: join(
      home,
      'runtime',
    ),
  })
  replaceFile({
    path: ledgerPath({ home }),
    text: JSON.stringify(ledger),
  })
}

export function beginBackupRetention({
  home,
  now = () => performance.now(),
}: {
  home: string
  now?(): number
}) {
  const ledger = readLedger({ home })
  const failure = failedStart({ home })

  if (ledger.starting || ledger.failure !== failure) {
    for (const backup of Object.values(ledger.backups)) {
      backup.healthyMs = 0
    }
  }

  ledger.failure = failure
  ledger.starting = true
  saveLedger({
    home,
    ledger,
  })
  let last: number | undefined
  let seen = new Map<string, string>()
  let unknownBefore = ''

  const finishRemoval = async ({
    name,
    stopped,
  }: {
    name: string
    stopped(): boolean
  }) => {
    if (existsSync(join(
      home,
      'backups',
    ))) {
      syncDirectory({
        dir: join(
          home,
          'backups',
        ),
      })
    }

    await rm(
      backupReceiptPath({
        home,
        name,
      }),
      { force: true },
    )

    if (stopped()) {
      return
    }

    delete ledger.backups[name]
    saveLedger({
      home,
      ledger,
    })
  }

  const credit = () => {
    const current = now()
    let elapsed = last === undefined ? 0 : Math.max(
      0,
      current - last,
    )
    last = current
    const failure = failedStart({ home })

    if (ledger.failure !== failure) {
      ledger.failure = failure
      elapsed = 0

      for (const backup of Object.values(ledger.backups)) {
        backup.healthyMs = 0
      }
    }

    const entries = listBackups({ home })
    const present = new Set(entries.map(entry => entry.name))

    for (const [
      name,
      saved,
    ] of Object.entries(ledger.backups)) {
      if (!present.has(name) && !saved.removing) {
        delete ledger.backups[name]
      }
    }

    for (const entry of entries) {
      if (!entry.kind) {
        continue
      }

      const known = ledger.backups[entry.name]

      if (known?.removing) {
        continue
      }

      if (!known) {
        recordBackup({
          home,
          path: join(
            home,
            'backups',
            entry.name,
          ),
          kind: entry.kind,
        })
      }

      const saved = known?.identity === entry.identity ? known : {
        identity: entry.identity,
        healthyMs: 0,
      }

      if (seen.get(entry.name) === entry.identity) {
        saved.healthyMs += elapsed
      }

      ledger.backups[entry.name] = saved
    }

    seen = new Map(entries.filter(entry => entry.kind).map(entry => [
      entry.name,
      entry.identity,
    ]))
    saveLedger({
      home,
      ledger,
    })

    return entries
  }

  return {
    ready() {
      ledger.starting = false
      credit()
    },
    failed() {
      recordFailedBackupStart({ home })
      ledger.failure = failedStart({ home })
      last = undefined
      ledger.starting = true

      for (const backup of Object.values(ledger.backups)) {
        backup.healthyMs = 0
      }

      saveLedger({
        home,
        ledger,
      })
    },
    stop() {
      if (!ledger.starting) {
        credit()
      }

      last = undefined
    },
    async check({ stopped = () => false }: { stopped?(): boolean } = {}) {
      if (ledger.starting || last === undefined || stopped()) {
        return
      }

      const started = performance.now()
      const entries = credit()
      const unknown = entries.filter(entry => !entry.kind && !Object.values(ledger.backups)
        .some(saved => saved.removing === entry.name)).map(entry => entry.name)
      const unknownKey = JSON.stringify(unknown)

      if (unknown.length && unknownKey !== unknownBefore) {
        log({
          operation: 'home.backup.unmanaged',
          level: 'warn',
          status: unknown.join(', '),
          count: unknown.length,
          ms: performance.now() - started,
        })
      }

      unknownBefore = unknownKey

      if (entries.some(entry => entry.name === '.')) {
        return
      }

      for (const [
        name,
        saved,
      ] of Object.entries(ledger.backups)) {
        if (stopped()) {
          return
        }

        if (!saved.removing && saved.healthyMs < HEALTHY_WEEK_MS) {
          continue
        }

        const original = join(
          home,
          'backups',
          name,
        )
        const removing = saved.removing ?? `.othrys-removing-${randomUUID()}`
        const staged = join(
          home,
          'backups',
          removing,
        )

        const recovering = existsSync(staged)

        if (saved.removing && !recovering && !existsSync(original)) {
          await finishRemoval({
            name,
            stopped,
          })
          continue
        }

        if (!recovering) {
          const eligible = entries.some(entry => entry.name === name && entry.kind
            && entry.identity === saved.identity)

          if (!eligible || backupIdentity({ path: original }) !== saved.identity) {
            continue
          }

          saved.removing = removing
          saveLedger({
            home,
            ledger,
          })
          renameSync(
            original,
            staged,
          )
          syncDirectory({
            dir: join(
              home,
              'backups',
            ),
          })
        }

        const stagedIdentity = backupIdentity({ path: staged })
        const sameFile = stagedIdentity?.split(':').slice(
          0,
          3,
        )
          .join(':') === saved.identity.split(':').slice(
          0,
          3,
        )
          .join(':')
        const unchanged = recovering ? sameFile : stagedIdentity === saved.identity

        if (!unchanged) {
          if (!existsSync(original)) {
            renameSync(
              staged,
              original,
            )
            syncDirectory({
              dir: join(
                home,
                'backups',
              ),
            })
            delete saved.removing
            saveLedger({
              home,
              ledger,
            })
          }

          log({
            operation: 'home.backup.reclaim',
            level: 'warn',
            name,
            status: 'Backup changed; left untouched',
            ms: performance.now() - started,
          })
          continue
        }

        await rm(
          staged,
          {
            recursive: true,
            force: true,
          },
        )

        if (stopped()) {
          return
        }

        await finishRemoval({
          name,
          stopped,
        })
        log({
          operation: 'home.backup.reclaim',
          name,
          ms: performance.now() - started,
        })
      }
    },
  }
}
