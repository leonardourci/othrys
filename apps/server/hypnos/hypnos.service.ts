import { randomUUID } from 'node:crypto'
import { renameSync } from 'node:fs'
import { othrysHome } from '#store/paths.ts'
import { syncDirectory } from '#store/storage.ts'
import type { Meta } from '#cli/command-meta.ts'
import { UsageError } from '#cli/define-command.ts'
import { background } from '#app/background.ts'
import { readSettingsFile } from '#settings/file.ts'
import { createKeepAwake, type KeepAwakeHost } from './keep-awake.ts'
import { appendMode, modeFile, readMode, readRules, rulesFile, saveRules } from './files.ts'
import { foldMode } from './reduce.ts'
import { hypnosDir } from './paths.ts'
import { queueModeNotice } from './steering.ts'
import { HYPNOS_FIXED_RULES } from './rules.ts'
import { readSkyCoordinates } from './sky-zone.ts'
import type { ModeEvent, HypnosMode } from './model.ts'
import type { HypnosPageState } from './page.ts'

export const HYPNOS_CONTEXT_ENDED = '<othrys-hypnos>Hypnos is off. Ordinary instructions apply.</othrys-hypnos>'
const running = new Map<string, HypnosService>()
type ModeReceipt = HypnosPageState & {
  rulesFile: string
  rules: string
}
interface HypnosService {
  invalidate(): void
  pages(): HypnosPageState
  subscribe({ changed }: { changed(): void }): () => void
  context({ titanId }: { titanId: string }): string
  read({ titanId }: { titanId: string }): ModeReceipt
  change({
    titanId,
    meta,
    enabled,
    rules,
  }: {
    titanId: string
    meta: Meta
    enabled?: boolean
    rules?: string
  }): Promise<ModeReceipt>
  checkDue(): Promise<void>
  close(): Promise<void>
}

export function hypnosContext({ titanId }: { titanId: string }): string {
  return running.get(othrysHome())?.context({ titanId }) ?? ''
}

export function hypnos(): HypnosService {
  const service = running.get(othrysHome())

  if (!service) {
    throw new UsageError({
      message: 'Hypnos is unavailable while the server is starting',
      fix: 'try again once Othrys is ready',
    })
  }

  return service
}

export async function createHypnos({
  keepAwake,
}: {
  keepAwake?: KeepAwakeHost
}): Promise<HypnosService> {
  const home = othrysHome()
  const epoch = randomUUID()
  let revision = 0
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const coordinates = readSkyCoordinates({ timeZone })
  const listeners = new Set<() => void>()

  const changed = () => {
    revision++

    for (const listener of listeners) {
      listener()
    }
  }

  let events: ModeEvent[] = []
  let mode: HypnosMode = {
    active: false,
    period: null,
  }
  let unreadable = false

  try {
    events = readMode()
    mode = foldMode({ events })
  } catch {
    unreadable = true
  }

  let closed = false
  let changes = Promise.resolve()
  let leased: string | undefined
  const pendingNotices = new Set<string>()
  const sentNotices = new Set<string>()
  const protection = createKeepAwake({
    ...keepAwake,
    changed,
  })

  const serialize = <T>({ run }: { run(): T | Promise<T> }): Promise<T> => {
    const result = changes.then(() => {
      if (closed) {
        throw new UsageError({
          message: 'Hypnos is stopping',
          fix: 'try again once Othrys is ready',
        })
      }

      return run()
    })
    changes = result.then(
      () => undefined,
      () => undefined,
    )

    return result
  }

  const reconcileProtection = async () => {
    const activeId = !unreadable && mode.active ? mode.period.id : undefined

    if (leased && leased !== activeId) {
      await protection.release({ periodId: leased })
      leased = undefined
    }

    if (activeId && leased !== activeId) {
      await protection.acquire({ periodId: activeId })
      leased = activeId
    }
  }

  const flushNotices = () => {
    const period = mode.period

    if (closed || unreadable || !period) {
      return
    }

    const active = mode.active

    for (const titanId of Object.keys(readSettingsFile().document.titans)) {
      const key = `${period.id}:${active}:${titanId}`

      if (sentNotices.has(key) || pendingNotices.has(key)) {
        continue
      }

      pendingNotices.add(key)
      background({
        name: 'hypnos.steering',
        context: { titanId },
        run: async () => {
          try {
            const queued = await queueModeNotice({
              period,
              active,
              titanId,
              current: () => !closed && mode.period?.id === period.id && mode.active === active,
            })

            if (queued) {
              sentNotices.add(key)
            }
          } finally {
            pendingNotices.delete(key)
          }
        },
      })
    }
  }

  const page = (): HypnosPageState => unreadable
    ? {
      available: false,
      epoch,
      revision,
      error: 'The saved Hypnos switch is unreadable. Turn Hypnos on or off to set it again; its damaged log will be kept.',
    }
    : {
      available: true,
      epoch,
      revision,
      ...mode,
      timeZone,
      coordinates,
      keepAwake: protection.state(),
    }
  const service: HypnosService = {
    invalidate: flushNotices,
    pages: page,
    subscribe: ({ changed }: { changed(): void }) => {
      listeners.add(changed)

      return () => listeners.delete(changed)
    },
    context: ({ titanId }: { titanId: string }): string => {
      if (unreadable) {
        return '<othrys-hypnos>The saved Hypnos switch is unreadable. Do not assume its mode or invent preferences; report the saved-switch error.</othrys-hypnos>'
      }

      if (!mode.active) {
        return ''
      }

      const preferences = readRules({ titanId }).trim()

      return `<othrys-hypnos period="${mode.period.id}">\nHypnos is on for all Titans until explicitly turned off. Keep ongoing work going. Ordinary messages do not turn it off.\nFixed rules, which preferences cannot override:\n${HYPNOS_FIXED_RULES.join('\n')}\n${preferences ? `Preferences for this Titan:\n${preferences}\n` : ''}</othrys-hypnos>`
    },
    read: ({ titanId }: { titanId: string }) => ({
      ...page(),
      rulesFile: rulesFile({ titanId }),
      rules: readRules({ titanId }),
    }),
    change: ({
      titanId,
      meta,
      enabled,
      rules,
    }: {
      titanId: string
      meta: Meta
      enabled?: boolean
      rules?: string
    }) => serialize({
      run: async () => {
        if (rules !== undefined) {
          saveRules({
            titanId,
            text: rules,
          })

          return service.read({ titanId })
        }

        if (enabled === undefined) {
          return service.read({ titanId })
        }

        const repeated = meta.id && events.find(event => event.id === meta.id)

        if (repeated && repeated.on !== enabled) {
          throw new UsageError({
            message: 'This action ID has different Hypnos content',
            fix: 'use its original action, or a new action ID',
          })
        }

        if (!repeated) {
          if (unreadable) {
            renameSync(
              modeFile(),
              `${modeFile()}.unreadable-${randomUUID()}`,
            )
            syncDirectory({ dir: hypnosDir() })
            events = []
            mode = {
              active: false,
              period: null,
            }
            unreadable = false
          }

          const periodId = enabled && !mode.active ? randomUUID() : mode.period?.id ?? null
          const event: ModeEvent = {
            v: 1,
            id: meta.id ?? randomUUID(),
            at: new Date().toISOString(),
            actor: meta.actor,
            titanId,
            on: enabled,
            periodId,
          }
          const next = foldMode({
            events: [
              ...events,
              event,
            ],
          })
          appendMode({ event })
          events.push(event)
          mode = next
          changed()
        }

        await reconcileProtection()
        flushNotices()

        return service.read({ titanId })
      },
    }),
    checkDue: () => serialize({
      run: async () => {
        await reconcileProtection()
        await protection.retry()
        flushNotices()
      },
    }),
    close: async () => {
      if (closed) {
        return
      }

      await changes
      closed = true
      await protection.close()

      if (running.get(home) === service) {
        running.delete(home)
      }
    },
  }
  running.set(
    home,
    service,
  )
  await reconcileProtection()
  flushNotices()

  return service
}
