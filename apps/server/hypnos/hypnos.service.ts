import { randomUUID } from 'node:crypto'
import { othrysHome } from '#store/paths.ts'
import type { Meta } from '#cli/command-meta.ts'
import { UsageError } from '#cli/define-command.ts'
import { TitanError } from '#store/errors.ts'
import { background } from '#app/background.ts'
import { appendNight, readNights, type NightReadIssue } from './files.ts'
import { nightRulesFile, readMemory, saveMemory } from '#memory/files.ts'
import { createNightRecovery } from './recovery.ts'
import { queueNightNotice } from './steering.ts'
import type { Night, SavedNight } from './model.ts'
import type { KeepAwakeHost } from './keep-awake.ts'
import { createNightRuntime } from './runtime.ts'
import { reportSubject } from './subject.ts'
import { saveRecord, type RecordContent } from './records.ts'
import { readSettingsFile } from '#settings/file.ts'
import { readSettings } from '#settings/store.ts'
import { nightPage, type HypnosPage, type HypnosPageState } from './page.ts'
import { nightCatchUp } from './catch-up.ts'

export const NIGHT_CONTEXT_ENDED = '<othrys-hypnos>Hypnos is not active for this Titan. Ordinary instructions apply.</othrys-hypnos>'

const MAX_TIMER_MS = 2_147_483_647
const running = new Map<string, HypnosService>()

interface HypnosService {
  invalidate(): void
  pages(): Record<string, HypnosPageState>
  page({ titanId }: { titanId: string }): HypnosPage
  subscribe({ changed }: { changed(): void }): () => void
  context({ titanId }: { titanId: string }): string
  change({
    titanId,
    meta,
    start,
    end,
    wakeAt,
    note,
    rules,
    applyRules,
  }: NightChange): Promise<Record<string, unknown>>
  report({
    meta,
    content,
    titanId,
    task,
    nightId,
  }: NightReport): Promise<Record<string, unknown>>
  catchUp({
    titanId,
    task,
    nightId,
  }: NightSelection): Promise<Record<string, unknown>>
  checkDue(): Promise<void>
  close(): Promise<void>
}

interface NightSelection {
  titanId: string
  task?: string
  nightId?: string
}
interface NightReport extends NightSelection {
  meta: Meta
  content: RecordContent
}

interface NightChange {
  titanId: string
  meta: Meta
  start?: boolean
  end?: boolean
  wakeAt?: string
  note?: string
  rules?: string
  applyRules?: boolean
  expectedNight?: string
}

export function nightContext({ titanId }: { titanId: string }): string {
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

function unreadable({ issues }: { issues: NightReadIssue[] }): TitanError {
  return new TitanError({
    message: `Cannot read the saved night in ${issues.map(issue => issue.path).join(', ')}; its log was left unchanged`,
    code: 'VALIDATION_ERROR',
  })
}

export async function createHypnos({
  keepAwake,
  observationIntervalMs,
}: {
  keepAwake?: KeepAwakeHost
  observationIntervalMs: number
}): Promise<HypnosService> {
  const home = othrysHome()
  const {
    nights,
    issues,
  } = readNights()
  const epoch = randomUUID()
  let revision = 0
  const listeners = new Set<() => void>()

  const changed = () => {
    revision++

    for (const listener of listeners) {
      listener()
    }
  }

  const runtime = createNightRuntime({
    restored: nights.filter(saved => !saved.night.endedAt).map(saved => saved.night),
    host: keepAwake,
    changed,
    observationIntervalMs,
  })
  let timer: NodeJS.Timeout | undefined
  let closed = false
  let changes = Promise.resolve()
  const deliveries = new Map<string, Promise<void>>()

  const recovery = createNightRecovery({
    nights,
    issues,
  })
  const titanIssues = recovery.relevant
  const latest = ({ titanId }: { titanId: string }) =>
    nights.findLast(saved => saved.night.titanId === titanId)
  const reconcile = ({
    freshNightId,
    retryProtection,
  }: {
    freshNightId?: string
    retryProtection?: boolean
  } = {}) => runtime.reconcile({
    nights: nights.filter(saved => latest({ titanId: saved.night.titanId }) === saved
      && !titanIssues({ titanId: saved.night.titanId }).length)
      .map(saved => saved.night),
    freshNightId,
    retryProtection,
  })
  const transition = ({ saved }: { saved: SavedNight }) =>
    saved.events.findLast(event => event.type === 'started' || event.type === 'ended' || event.type === 'instructions' || event.type === 'wake-changed')!

  const flushNotices = () => {
    if (closed) {
      return
    }

    for (const saved of nights) {
      if (latest({ titanId: saved.night.titanId }) !== saved) {
        continue
      }

      if (titanIssues({ titanId: saved.night.titanId }).length) {
        continue
      }

      const event = transition({ saved })

      for (const titanId of event.recipients) {
        const key = `${event.id}:${titanId}`
        const queued = saved.events.some(receipt => receipt.type === 'notice-queued' && receipt.transition === event.id && receipt.titanId === titanId)

        if (queued || deliveries.has(key)) {
          continue
        }

        let finished!: () => void
        const pending = new Promise<void>(resolve => finished = resolve)
        deliveries.set(
          key,
          pending,
        )
        background({
          name: 'hypnos.steering',
          context: { titanId },
          run: async () => {
            try {
              if (closed) {
                return
              }

              await queueNightNotice({
                saved,
                transition: event.id,
                titanId,
                current: () => latest({ titanId: saved.night.titanId }) === saved
                  && transition({ saved }).id === event.id,
              })
            } finally {
              deliveries.delete(key)
              finished()
            }
          },
        })
      }
    }
  }

  const expire = () => {
    const now = new Date().toISOString()
    let ended = false

    for (const saved of nights) {
      const errors = titanIssues({ titanId: saved.night.titanId })

      const latestNight = latest({ titanId: saved.night.titanId }) === saved

      if (!latestNight || saved.night.endedAt || saved.night.wakeAt > now || errors.length) {
        continue
      }

      appendNight({
        saved,
        event: {
          v: 1,
          id: `${saved.night.id}:wake`,
          type: 'ended',
          at: now,
          recipients: [saved.night.titanId],
          titanId: saved.night.titanId,
          actor: 'othrys',
          reason: 'wake time',
        },
      })
      ended = true
    }

    return ended
  }

  const arm = () => {
    clearTimeout(timer)
    const next = nights.filter(saved => latest({ titanId: saved.night.titanId }) === saved
      && !saved.night.endedAt
      && !titanIssues({ titanId: saved.night.titanId }).length)
      .map(saved => Date.parse(saved.night.wakeAt))

    if (closed || !next.length) {
      return
    }

    timer = setTimeout(
      () => background({
        name: 'hypnos.wake',
        run: () => service.checkDue(),
      }),
      Math.min(
        MAX_TIMER_MS,
        Math.max(
          0,
          Math.min(...next) - Date.now(),
        ),
      ),
    ).unref()
  }

  const serialize = <T>({ run }: { run(): T | Promise<T> }): Promise<T> => {
    const result = changes.then(() => {
      if (closed) {
        throw new UsageError({
          message: 'Hypnos is stopping',
          fix: 'retry once Othrys is ready',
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

  const selectNight = ({
    titanId,
    task,
    nightId,
  }: NightSelection) => {
    const subject = reportSubject({
      titanId,
      task,
    })

    if (!nightId) {
      const errors = titanIssues({ titanId: subject.titanId })

      if (errors.length) {
        throw unreadable({ issues: errors })
      }
    }

    const saved = nightId
      ? nights.find(candidate => candidate.night.id === nightId)
      : latest({ titanId: subject.titanId })

    if (!saved) {
      throw new UsageError({
        message: 'No saved night matches this report',
        fix: 'pass --night with a saved night ID, or start a night for the task’s Titan',
      })
    }

    return {
      saved,
      subject,
    }
  }

  const readRules = new Map<string, string>()
  let cachedPages: Record<string, HypnosPageState> = {}
  let cachedRevision = -1
  let cachedSettings = -1
  const service: HypnosService = {
    invalidate: changed,
    subscribe: ({ changed }) => {
      listeners.add(changed)

      return () => {
        listeners.delete(changed)
      }
    },
    page: ({ titanId }) => {
      const errors = titanIssues({ titanId })

      if (errors.length) {
        throw unreadable({ issues: errors })
      }

      const night = latest({ titanId })?.night

      const page = nightPage({
        titanId,
        night,
        epoch,
        revision,
        facts: runtime.view({ night }),
      })
      const previousRules = readRules.get(titanId)
      readRules.set(
        titanId,
        page.rulesRevision,
      )

      if (previousRules !== undefined && previousRules !== page.rulesRevision) {
        changed()

        return {
          ...page,
          revision,
        }
      }

      return page
    },
    pages: () => {
      const settingsRevision = readSettings().revision

      if (cachedRevision === revision && cachedSettings === settingsRevision) {
        return cachedPages
      }

      const pages: Record<string, HypnosPageState> = {}

      for (const titanId of Object.keys(readSettingsFile().document.titans)) {
        try {
          pages[titanId] = service.page({ titanId })
        } catch (error) {
          pages[titanId] = {
            available: false,
            titanId,
            error: error instanceof Error ? error.message : String(error),
          }
        }
      }

      cachedPages = pages
      cachedRevision = revision
      cachedSettings = settingsRevision

      return cachedPages
    },
    report: ({
      meta,
      content,
      ...selection
    }) => serialize({
      run: () => {
        const {
          saved,
          subject,
        } = selectNight(selection)

        return saveRecord({
          night: saved.night,
          taskId: subject.taskId,
          titanId: subject.titanId,
          meta,
          content,
        })
      },
    }),
    catchUp: async ({
      titanId,
      task,
      nightId,
    }) => {
      const snapshot = await serialize({
        run: () => {
          const { saved } = selectNight({
            titanId,
            task,
            nightId,
          })

          return structuredClone(saved)
        },
      })

      return nightCatchUp({
        saved: snapshot,
        now: new Date().toISOString(),
      })
    },
    context: ({ titanId }) => {
      if (titanIssues({ titanId }).length) {
        return '<othrys-hypnos>The saved Hypnos state for this Titan is unreadable. Do not assume that its night has ended or invent its instructions; report the saved-night error.</othrys-hypnos>'
      }

      const night = latest({ titanId })?.night

      if (!night || night.endedAt) {
        return ''
      }

      return `<othrys-hypnos night="${night.id}" instructions="${night.instructionVersion}">\nHypnos is active until ${night.wakeAt}. These instructions apply only to this night, above ordinary remembered preferences. They grant no new authority.\nRecord decisions with othrys hypnos --night ${night.id} --decision "what" --why "why" --effect "owner effect" --alternatives "options and trade-offs" --event-id <stable-id>. Record results with --night ${night.id} --result "what is done or its state" --proof "link or evidence" --state open --event-id <stable-id>; use --state done only when done. Missing fields are saved and named in the receipt. Use --task for another task; late reports keep this --night ID.\nNight rules of this Titan:\n${night.rules}\n${night.note ? `Tonight only, taking precedence:\n${night.note}\n` : ''}</othrys-hypnos>`
    },
    checkDue: () => {
      if (closed) {
        return Promise.resolve()
      }

      const next = changes.then(async () => {
        expire()
        await reconcile({ retryProtection: true })
        arm()
        flushNotices()
        changed()
      })
      changes = next.catch(() => undefined)

      return next
    },
    change: ({
      titanId,
      meta,
      start,
      end,
      wakeAt,
      note,
      rules,
      applyRules,
      expectedNight,
    }) => {
      const result = changes.then(async () => {
        if (closed) {
          throw new UsageError({
            message: 'Hypnos is stopping',
            fix: 'retry once Othrys is ready',
          })
        }

        const rulesFile = nightRulesFile({ titanId })
        const savedRules = readMemory({ file: rulesFile })
        const repeatedRecovery = recovery.repeated({ id: meta.id })
        const repeatedNight = meta.id
          ? nights.find(candidate =>
            candidate.events.some(event => event.id === meta.id))
          : undefined
        const currentNight = latest({ titanId })?.night
        const alreadyRunning = currentNight !== undefined
          && !currentNight.endedAt
          && currentNight.wakeAt > new Date().toISOString()
        const actionSeen = repeatedRecovery || repeatedNight

        const joinsActiveNight = start && alreadyRunning
        const differentNight = expectedNight !== undefined && expectedNight !== (currentNight?.id ?? 'none')

        if (!actionSeen && differentNight && !joinsActiveNight) {
          throw new UsageError({
            message: 'This Titan has a different night now',
            fix: 'read Tonight again before changing this night',
          })
        }

        const changesWake = wakeAt !== undefined && !start
        const wake = wakeAt ? Date.parse(wakeAt) : NaN

        const invalidWake = !Number.isFinite(wake) || wake <= Date.now()
        const startsNight = start && !alreadyRunning

        if (!actionSeen && (startsNight || changesWake) && invalidWake) {
          throw new UsageError({
            message: 'A night needs a future wake moment',
            fix: 'give --wake-at as a date and time with an explicit timezone',
          })
        }

        if (!actionSeen && startsNight && !savedRules.trim()) {
          throw new UsageError({
            message: 'No saved night rules for this Titan',
            fix: 'write its Markdown night rules before starting Hypnos',
          })
        }

        const errors = titanIssues({ titanId })
        const cleared = (start || end) && !actionSeen ? recovery.clear({
          titanId,
          meta,
        }) : false

        if (errors.length && !cleared) {
          throw unreadable({ issues: errors })
        }

        const expired = expire()
        const changesNight = start || end || applyRules
        const editsText = wakeAt !== undefined || note !== undefined || rules !== undefined

        const ordinaryRead = !changesNight && !editsText && !expired

        if (ordinaryRead) {
          return service.page({ titanId })
        }

        if (rules !== undefined) {
          saveMemory({
            file: rulesFile,
            text: rules,
          })
        }

        const currentRules = rules ?? savedRules
        let saved = latest({ titanId })
        const repeatedTitan = repeatedNight?.night.titanId ?? repeatedRecovery?.titanId

        if (actionSeen && repeatedTitan !== titanId) {
          throw new UsageError({
            message: 'This action ID belongs to another Titan',
            fix: 'use a different action ID',
          })
        }

        const active = saved && !saved.night.endedAt ? saved : undefined
        const id = meta.id ?? randomUUID()
        let freshNightId: string | undefined

        if (!actionSeen && start && !active) {
          const nightId = randomUUID()
          const at = new Date().toISOString()
          const night: Night = {
            id: nightId,
            folder: `${at.slice(
              0,
              10,
            )}-${at.slice(
              11,
              16,
            ).replace(
              ':',
              '',
            )}--${nightId}`,
            order: (nights.at(-1)?.night.order ?? 0) + 1,
            titanId,
            actor: meta.actor,
            startedAt: at,
            wakeAt: new Date(wake).toISOString(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            rules: currentRules,
            note: note ?? '',
            instructionVersion: 1,
          }
          saved = {
            night,
            events: [],
          }
          appendNight({
            saved,
            event: {
              v: 1,
              id,
              at,
              recipients: [titanId],
              type: 'started',
              night,
            },
          })
          nights.push(saved)
          freshNightId = nightId
        } else if (!actionSeen && active && end) {
          appendNight({
            saved: active,
            event: {
              v: 1,
              id,
              at: meta.at,
              recipients: [titanId],
              type: 'ended',
              reason: 'explicit wake',
              titanId,
              actor: meta.actor,
            },
          })
        } else if (!actionSeen && active && changesWake) {
          appendNight({
            saved: active,
            event: {
              v: 1,
              id,
              at: meta.at,
              recipients: [titanId],
              type: 'wake-changed',
              wakeAt: new Date(wake).toISOString(),
              titanId,
              actor: meta.actor,
            },
          })
        } else if (!actionSeen && active && (applyRules || !start && note !== undefined)) {
          appendNight({
            saved: active,
            event: {
              v: 1,
              id,
              at: meta.at,
              recipients: [titanId],
              type: 'instructions',
              rules: applyRules ? currentRules : active.night.rules,
              note: note ?? active.night.note,
            },
          })
        } else if (!actionSeen && saved && (start || end)) {
          appendNight({
            saved,
            event: {
              v: 1,
              id,
              at: meta.at,
              recipients: [],
              type: 'coalesced',
              action: start ? 'start' : 'end',
              titanId,
              actor: meta.actor,
            },
          })
        } else if (!actionSeen && end && cleared) {
          recovery.end({
            titanId,
            meta,
          })
        } else if (!actionSeen && (end || applyRules || changesWake || note !== undefined)) {
          throw new UsageError({
            message: 'This Titan has no active night',
            fix: 'start Hypnos before changing tonight’s instructions',
          })
        }

        await reconcile({ freshNightId })
        arm()
        flushNotices()
        changed()

        return service.page({ titanId })
      })
      changes = result.then(
        () => undefined,
        () => undefined,
      )

      return result
    },
    async close() {
      closed = true
      clearTimeout(timer)
      await changes
      await runtime.close()
      await Promise.all(deliveries.values())
      running.delete(home)
    },
  }
  running.set(
    home,
    service,
  )
  expire()
  await reconcile()
  arm()

  return service
}
