import { log } from '#diagnostics/diagnostics.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { othrysHome } from '#store/paths.ts'
import type { Meta } from '#cli/command-meta.ts'
import { UsageError } from '#cli/define-command.ts'
import { background } from '#app/background.ts'
import { computerTimezone } from '#schedules/timing.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { createKeepAwake, type KeepAwakeHost } from './keep-awake.ts'
import { appendMode, modeFile, readMode, readRules, rulesFile, saveRules, replaceDamagedMode, syncMode } from './files.ts'
import { summaryReceipt, summaryHistory, writeSummary, type SummaryInput } from './summary.ts'
import { readRecords, saveReport, type ReportInput } from './records.ts'
import { foldMode, modeHistory } from './reduce.ts'
import { changesSummary } from './facts.ts'
import type { TitanEvent } from '#store/model.ts'
import type { PeriodLocation } from './paths.ts'
import { queueModeNotice, recoverSteering, summaryInstructions, reportingInstructions, type SummaryRequest } from './steering.ts'
import { HYPNOS_FIXED_RULES } from './rules.ts'
import { readSkyCoordinates } from './sky-zone.ts'
import type { ModeEvent, HypnosMode } from './model.ts'
import type { HypnosPageState, HypnosClock } from './page.ts'

export const HYPNOS_CONTEXT_ENDED = '<othrys-hypnos>Hypnos is off. Ordinary instructions apply.</othrys-hypnos>'
const running = new Map<string, HypnosService>()
type ModeReceipt = HypnosPageState & {
  rulesFile: string
  rules: string
  rulesError?: string
  recoveredFile?: string
}
interface ContextInput {
  titanId: string
  summarize?: boolean
}

interface HypnosService {
  factsChanged({
    titanId,
    events,
    at,
  }: {
    titanId?: string
    events?: readonly TitanEvent[]
    at?: string
  }): void
  activityFilled(): void
  flushNotices(): void
  pages(): HypnosPageState
  clock(): HypnosClock
  subscribe({ changed }: { changed(): void }): () => void
  context({ ...input }: ContextInput): string
  read({ titanId }: { titanId: string }): ModeReceipt
  summary({
    titanId,
    periodId,
  }: {
    titanId: string
    periodId?: string
  }): ReturnType<typeof summaryReceipt>
  history({ titanId }: { titanId: string }): ReturnType<typeof summaryHistory>
  writeSummary({ ...input }: SummaryInput): Promise<ReturnType<typeof writeSummary>>
  report({ ...input }: ReportInput): Promise<ReturnType<typeof saveReport>>
  change({
    titanId,
    meta,
    enabled,
    rules,
    expectedRules,
    expectedPeriod,
  }: {
    titanId: string
    meta: Meta
    enabled?: boolean
    rules?: string
    expectedRules?: string
    expectedPeriod?: string
  }): Promise<ModeReceipt>
  checkDue(): Promise<void>
  close(): Promise<void>
}

export function hypnosContext({ ...input }: ContextInput): string {
  return running.get(othrysHome())?.context(input) ?? ''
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
  let needsSync = false

  try {
    events = readMode()
    mode = foldMode({ events })
  } catch {
    unreadable = true
  }

  let closed = false
  const currentHome = () => !closed && home === othrysHome()
  const available = () => currentHome() && !unreadable && !needsSync
  let changes = Promise.resolve()
  let leased: string | undefined
  const pendingNotices = new Map<string, Promise<void>>()
  const sentNotices = new Set<string>()
  const protection = createKeepAwake({
    ...keepAwake,
    changed,
  })

  const serialize = <T>({ run }: { run(): T | Promise<T> }): Promise<T> => {
    const result = changes.then(() => {
      if (!currentHome()) {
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
    const activeId = !unreadable && !needsSync && mode.active ? mode.period.id : undefined

    if (leased && leased !== activeId) {
      await protection.release({ periodId: leased })
      leased = undefined
    }

    if (activeId && leased !== activeId) {
      await protection.acquire({ periodId: activeId })
      leased = activeId
    }
  }

  let filling = true
  let readDuringFill = false
  const sources = new Map<string, string>()
  const scheduled = new Set<string>()
  const failed = new Map<string, SummaryRequest>()

  const steer = async ({
    titanId,
    period,
  }: PeriodLocation) => {
    const key = `${period.id}:${titanId}`
    const receipt = summaryReceipt({
      titanId,
      period,
    })

    const version = `${receipt.source}:${receipt.summary?.revision ?? 0}`

    if (sources.get(key) === version) {
      return
    }

    if (sources.has(key) || receipt.behind) {
      changed()
    }

    if (receipt.behind) {
      const queued = await queueModeNotice({
        titanId,
        period,
        version,
        active: !period.endedAt,
        current: available,
      })

      if (!queued) {
        return
      }
    }

    sources.set(
      key,
      version,
    )
  }

  const requestSummary = ({ ...request }: SummaryRequest) => {
    const {
      titanId,
      period,
      reportsSince,
    } = request
    const key = `${period.id}:${titanId}:${period.endedAt ?? ''}:${reportsSince ?? ''}`

    if (!available() || scheduled.has(key)) {
      return
    }

    scheduled.add(key)
    background({
      name: 'hypnos.steering',
      context: { titanId },
      run: () => {
        if (!currentHome()) {
          scheduled.delete(key)

          return
        }

        return serialize({
          run: async () => {
            scheduled.delete(key)

            if (!available()) {
              failed.set(
                key,
                request,
              )

              return
            }

            failed.delete(key)

            if (period.endedAt
              ? !periods().has(period.id)
              : !mode.active || mode.period.id !== period.id) {
              return
            }

            if (reportsSince) {
              const last = readRecords(request).records.at(-1)

              if (!last || last.at < reportsSince) {
                return
              }
            }

            await steer(request)
          },
        })
      },
      retry: () => failed.set(
        key,
        request,
      ),
    })
  }

  const owedEnds = new Map<string, PeriodLocation>()

  const sendNotice = ({
    titanId,
    period,
  }: PeriodLocation) => {
    const active = !period.endedAt
    const key = `${period.id}:${active}:${titanId}`

    if (sentNotices.has(key) || pendingNotices.has(key)) {
      return
    }

    if (!active) {
      owedEnds.set(
        key,
        {
          titanId,
          period,
        },
      )
    }

    let finished!: () => void
    pendingNotices.set(
      key,
      new Promise<void>(resolve => finished = resolve),
    )
    background({
      name: 'hypnos.steering',
      context: { titanId },
      run: async () => {
        try {
          const queued = await queueModeNotice({
            period,
            active,
            titanId,
            current: () => available() && (active
              ? mode.active && mode.period.id === period.id
              : periods().has(period.id)),
          })

          if (queued) {
            sentNotices.add(key)
            owedEnds.delete(key)

            if (active) {
              requestSummary({
                titanId,
                period,
              })
            }
          }
        } finally {
          pendingNotices.delete(key)
          finished()
        }
      },
    })
  }

  const flushNotices = () => {
    const period = mode.period

    if (!available() || !period) {
      return
    }

    for (const location of owedEnds.values()) {
      sendNotice(location)
    }

    for (const titanId of Object.keys(readSettingsFile().document.titans)) {
      sendNotice({
        titanId,
        period,
      })
    }
  }

  const preferenceFailures = new Map<string, string>()
  let clockTimeZone = computerTimezone()
  let clockCoordinates = readSkyCoordinates({ timeZone: clockTimeZone })

  const preferences = ({ titanId }: { titanId: string }) => {
    try {
      const rules = readRules({ titanId })
      preferenceFailures.delete(titanId)

      return { rules }
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error)) {
        throw error
      }

      const code = String(error.code)

      if (preferenceFailures.get(titanId) !== code) {
        preferenceFailures.set(
          titanId,
          code,
        )
        log({
          level: 'warn',
          operation: 'hypnos.preferences',
          name: 'read',
          titanId,
          error,
        })
      }

      return {
        rules: '',
        rulesError: `Preferences could not be read from ${rulesFile({ titanId })}. Do not assume any missing preferences.`,
      }
    }
  }

  const reconcileJournal = () => {
    if (!needsSync) {
      return
    }

    let saved: ModeEvent[]
    let savedMode: HypnosMode

    try {
      saved = readMode()
      savedMode = foldMode({ events: saved })
    } catch {
      unreadable = true
      needsSync = false
      changed()

      return
    }

    if (saved.length) {
      syncMode()
    }

    events = saved
    mode = savedMode
    unreadable = false
    needsSync = false
    changed()
    service.factsChanged({})
  }

  const page = (): HypnosPageState => unreadable || needsSync
    ? {
      available: false,
      epoch,
      revision,
      error: needsSync ? 'The Hypnos switch could not be confirmed on disk. Retry the same action.' : 'The saved Hypnos switch is unreadable. Turn Hypnos on or off to set it again; its damaged log will be kept.',
    }
    : {
      available: true,
      epoch,
      revision,
      ...mode,
      timeZone: computerTimezone(),
      keepAwake: protection.state(),
    }

  const periods = () => {
    if (unreadable || needsSync) {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: 'The saved Hypnos switch could not be read. Restore the switch before using its periods.',
      })
    }

    return modeHistory({ events }).periods
  }

  const selectedPeriod = ({ periodId }: { periodId?: string }) => {
    const history = periods()
    const period = periodId === undefined ? mode.period : history.get(periodId)

    if (!period) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: periodId ? `Unknown Hypnos period ${periodId}` : 'No Hypnos period has started yet',
      })
    }

    return period
  }

  const service: HypnosService = {
    flushNotices,
    pages: page,
    factsChanged: ({
      titanId,
      events: updates,
      at,
    }) => {
      if (!available() || updates && !changesSummary({ events: updates })) {
        return
      }

      let period = mode.active ? mode.period : undefined

      if (at && (!period || at < period.startedAt)) {
        if (!mode.period || mode.period.endedAt && at > mode.period.endedAt) {
          return
        }

        period = [...periods().values()].findLast(item =>
          item.startedAt <= at && (!item.endedAt || at <= item.endedAt))
      }

      if (!period) {
        return
      }

      const recipients = titanId ? [titanId] : Object.keys(readSettingsFile().document.titans)

      for (const id of recipients) {
        requestSummary({
          titanId: id,
          period,
        })
      }
    },
    activityFilled: () => {
      filling = false

      if (!available()) {
        return
      }

      if (readDuringFill) {
        changed()
      }

      service.factsChanged({})
    },
    clock: () => {
      const currentZone = computerTimezone()

      if (currentZone !== clockTimeZone) {
        clockCoordinates = readSkyCoordinates({ timeZone: currentZone })
        clockTimeZone = currentZone
      }

      return {
        now: Date.now(),
        timeZone: clockTimeZone,
        coordinates: clockCoordinates,
      }
    },
    subscribe: ({ changed }: { changed(): void }) => {
      listeners.add(changed)

      return () => listeners.delete(changed)
    },
    context: ({
      titanId,
      summarize,
    }) => {
      if (unreadable || needsSync) {
        return '<othrys-hypnos>The saved Hypnos switch is unreadable. Do not assume its mode or invent preferences; report the saved-switch error.</othrys-hypnos>'
      }

      if (!mode.active) {
        return ''
      }

      const saved = preferences({ titanId })
      const currentRules = saved.rules.trim()
      const reporting = reportingInstructions(mode)
      const writing = summarize ? `\n${summaryInstructions(mode)}` : ''

      return `<othrys-hypnos period="${mode.period.id}">\nHypnos is on for all Titans until explicitly turned off. Keep ongoing work going. Ordinary messages do not turn it off.\nFixed rules, which preferences cannot override:\n${HYPNOS_FIXED_RULES.join('\n')}\n${currentRules ? `Preferences for this Titan:\n${currentRules}\n` : ''}${saved.rulesError ? `${saved.rulesError}\n` : ''}${reporting}${writing}\n</othrys-hypnos>`
    },
    read: ({ titanId }: { titanId: string }) => ({
      ...page(),
      rulesFile: rulesFile({ titanId }),
      ...preferences({ titanId }),
    }),
    summary: ({
      titanId,
      periodId,
    }) => {
      if (filling) {
        readDuringFill = true
      }

      return summaryReceipt({
        titanId,
        period: selectedPeriod({ periodId }),
      })
    },
    history: ({ titanId }) => summaryHistory({
      titanId,
      periods: [...periods().values()].reverse(),
    }),
    writeSummary: ({ ...input }) => serialize({
      run: () => {
        const receipt = writeSummary({
          ...input,
          period: selectedPeriod(input),
        })

        if (!receipt.duplicate) {
          sources.set(
            `${input.periodId}:${input.titanId}`,
            `${input.source}:${receipt.revision}`,
          )
          changed()
        }

        return receipt
      },
    }),
    report: ({ ...input }) => serialize({
      run: () => {
        const period = selectedPeriod(input)
        const saved = preferences(input)
        const receipt = saveReport({
          ...input,
          period,
          preferences: saved.rulesError ? null : saved.rules,
        })

        if (saved.rulesError) {
          receipt.warnings.push(saved.rulesError)
        }

        if (!receipt.duplicate) {
          changed()
        }

        requestSummary({
          titanId: input.titanId,
          period,
        })

        return receipt
      },
    }),
    change: ({
      titanId,
      meta,
      enabled,
      rules,
      expectedRules,
      expectedPeriod,
    }) => serialize({
      run: async () => {
        if (rules !== undefined) {
          if (expectedRules !== undefined) {
            const current = readRules({ titanId })

            if (current !== expectedRules && current !== rules) {
              throw new TitanError({
                code: 'REVISION_CONFLICT',
                message: 'These Hypnos preferences changed while you were editing',
                help: ['Read the latest preferences and try the change again.'],
              })
            }
          }

          try {
            saveRules({
              titanId,
              text: rules,
            })
          } finally {
            changed()
          }

          return service.read({ titanId })
        }

        if (enabled === undefined) {
          return service.read({ titanId })
        }

        reconcileJournal()
        const repeated = meta.id && events.find(event => event.id === meta.id)

        if (repeated && repeated.on !== enabled) {
          throw new UsageError({
            message: 'This action ID has different Hypnos content',
            fix: 'use its original action, or a new action ID',
          })
        }

        if (repeated) {
          try {
            syncMode()
          } catch (error) {
            needsSync = true
            changed()
            throw error
          }
        }

        let recoveredFile: string | undefined

        if (!repeated) {
          const previousId = mode.period?.id ?? 'none'
          const coalescingStart = enabled && mode.active

          const stale = expectedPeriod !== undefined && expectedPeriod !== previousId

          if (!unreadable && stale && !coalescingStart) {
            throw new UsageError({
              message: 'Hypnos changed before this action arrived',
              fix: 'read the current mode and choose the action again',
            })
          }

          const previousEvents = unreadable ? [] : events
          const previousMode: HypnosMode = unreadable ? {
            active: false,
            period: null,
          } : mode
          let periodId = previousMode.period?.id ?? null

          if (enabled && !previousMode.active) {
            periodId = randomUUID()
          }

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
              ...previousEvents,
              event,
            ],
          })

          try {
            if (unreadable) {
              recoveredFile = `${modeFile()}.unreadable-${randomUUID()}`
              replaceDamagedMode({
                event,
                backup: recoveredFile,
              })
            } else {
              appendMode({ event })
            }
          } catch (error) {
            needsSync = true
            changed()
            throw error
          }

          const visibleChange = unreadable || !isDeepStrictEqual(
            next,
            mode,
          )
          events = [
            ...previousEvents,
            event,
          ]
          mode = next
          unreadable = false

          if (visibleChange) {
            changed()
          }
        }

        await reconcileProtection()
        flushNotices()

        return {
          ...service.read({ titanId }),
          recoveredFile,
        }
      },
    }),
    checkDue: () => serialize({
      run: async () => {
        reconcileJournal()
        await reconcileProtection()
        await protection.retry()
        flushNotices()

        for (const request of failed.values()) {
          requestSummary(request)
        }
      },
    }),
    close: async () => {
      if (closed) {
        return
      }

      changes = changes.then(() => {
        closed = true
      })
      await changes
      await protection.close()
      await Promise.all(pendingNotices.values())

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

  if (available() && mode.period) {
    for (const titanId of Object.keys(readSettingsFile().document.titans)) {
      background({
        name: 'hypnos.steering',
        context: { titanId },
        run: () => {
          if (available()) {
            recoverSteering({
              titanId,
              periods: periods().values(),
              finalNotice: sendNotice,
              requestSummary,
            })
          }
        },
      })
    }
  }

  return service
}
