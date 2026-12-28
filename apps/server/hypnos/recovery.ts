import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { appendJournal } from '#store/journal.ts'
import { privateDir, syncDirectory } from '#store/storage.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { inform } from '#cli/command-notices.ts'
import { TitanError } from '#store/errors.ts'
import type { Meta } from '#cli/command-meta.ts'
import type { SavedNight } from './model.ts'
import type { NightReadIssue } from './files.ts'
import { hypnosDir } from './paths.ts'

const DAY_MS = 24 * 60 * 60_000
const OLD_NIGHT_DAYS = 2
const recoverySchema = z.object({
  v: z.literal(1),
  id: z.string(),
  at: z.iso.datetime(),
  type: z.enum([
    'ignored',
    'set-aside',
    'ended',
  ]),
  folder: z.string().optional(),
  workspaceId: z.string().optional(),
  command: z.string().optional(),
})
type RecoveryRecord = z.infer<typeof recoverySchema>

export function createNightRecovery({
  nights,
  issues,
}: {
  nights: SavedNight[]
  issues: NightReadIssue[]
}) {
  const path = join(
    hypnosDir(),
    'recovery.log',
  )
  const records: RecoveryRecord[] = []

  if (existsSync(path)) {
    for (const line of readFileSync(
      path,
      'utf8',
    ).split('\n')
      .filter(Boolean)) {
      try {
        records.push(recoverySchema.parse(JSON.parse(line)))
      } catch {
        log({
          level: 'warn',
          operation: 'hypnos.recovery',
          status: 'unreadable receipt',
          file: path,
        })
      }
    }
  }

  let pending = [...issues]

  const save = ({ record }: { record: RecoveryRecord }) => {
    appendJournal({
      path,
      entry: record,
    })
    records.push(record)
  }

  const folderTime = ({ folder }: { folder?: string }) => {
    if (!folder || !/^\d{4}-\d{2}-\d{2}-\d{4}--/.test(folder)) {
      return undefined
    }

    const moment = `${folder.slice(
      0,
      10,
    )}T${folder.slice(
      11,
      13,
    )}:${folder.slice(
      13,
      15,
    )}:00.000Z`

    return z.iso.datetime().safeParse(moment).success ? moment : undefined
  }

  const relevant = ({ workspaceId }: { workspaceId?: string }): NightReadIssue[] => {
    pending = pending.filter(issue => {
      const time = folderTime({ folder: issue.folder })
      const latest = nights.findLast(saved => saved.night.workspaceId === issue.workspaceId)
      let superseded = false

      if (latest && issue.order !== undefined) {
        superseded = latest.night.order > issue.order
      } else if (latest && time !== undefined) {
        const latestTime = folderTime({ folder: latest.night.folder })
        superseded = latestTime !== undefined && latestTime > time
      }

      const aged = time !== undefined && Date.now() - Date.parse(time) > OLD_NIGHT_DAYS * DAY_MS

      if (!superseded && !aged) {
        return true
      }

      if (!records.some(record => record.type === 'ignored' && record.folder === issue.folder)) {
        save({
          record: {
            v: 1,
            id: randomUUID(),
            at: new Date().toISOString(),
            type: 'ignored',
            folder: issue.folder,
            workspaceId: issue.workspaceId,
          },
        })
        log({
          level: 'warn',
          operation: 'hypnos.recovery',
          status: 'ignored',
          name: issue.folder,
          file: issue.path,
        })
      }

      return false
    })

    return pending.filter(issue => !issue.workspaceId || issue.workspaceId === workspaceId)
  }

  return {
    relevant,
    endedWorkspaces: () => [
      ...new Set(records.filter(record => record.type === 'ended' && record.workspaceId !== undefined)
        .map(record => record.workspaceId!)),
    ],
    repeated: ({ id }: { id?: string }) => records.find(record => record.type === 'ended' && record.command === id && id !== undefined),
    clear: ({
      workspaceId,
      meta,
    }: {
      workspaceId?: string
      meta: Meta
    }): boolean => {
      const errors = relevant({ workspaceId })

      for (const issue of errors) {
        if (!issue.folder) {
          throw new TitanError({
            message: `Cannot set aside unreadable Hypnos folder ${issue.path}`,
            code: 'VALIDATION_ERROR',
          })
        }

        const archive = join(
          hypnosDir(),
          'set-aside',
        )
        privateDir({
          dir: archive,
          durable: true,
        })
        const destination = join(
          archive,
          issue.folder,
        )
        renameSync(
          join(
            hypnosDir(),
            issue.folder,
          ),
          destination,
        )
        syncDirectory({ dir: archive })
        syncDirectory({ dir: hypnosDir() })
        save({
          record: {
            v: 1,
            id: randomUUID(),
            at: meta.at,
            type: 'set-aside',
            folder: issue.folder,
            workspaceId,
            command: meta.id,
          },
        })
        pending = pending.filter(saved => saved !== issue)
        inform({
          reason: `Set aside unreadable night ${issue.folder} in ${destination}; its files are unchanged.`,
          clear: 'The requested Hypnos action can continue.',
        })
        log({
          level: 'warn',
          operation: 'hypnos.recovery',
          status: 'set-aside',
          name: issue.folder,
          file: issue.path,
        })
      }

      return errors.length > 0 || records.some(record => record.type === 'set-aside' && meta.id !== undefined && record.command === meta.id && record.workspaceId === workspaceId)
    },
    end: ({
      workspaceId,
      meta,
    }: {
      workspaceId: string
      meta: Meta
    }) => save({
      record: {
        v: 1,
        id: randomUUID(),
        at: meta.at,
        type: 'ended',
        workspaceId,
        command: meta.id,
      },
    }),
  }
}
