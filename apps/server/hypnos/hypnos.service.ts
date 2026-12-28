import { loadTitan } from '#store/store.ts'
import { randomUUID } from 'node:crypto'
import { othrysHome } from '#store/paths.ts'
import type { Meta } from '#cli/command-meta.ts'
import { UsageError } from '#cli/define-command.ts'
import { TitanError } from '#store/errors.ts'
import { background } from '#app/background.ts'
import { appendNight, readNights, type NightReadIssue } from './files.ts'
import { nightWorkspace, saveNightRules } from './workspace.ts'
import { createNightRecovery } from './recovery.ts'
import { nightRecipients, queueNightNotice } from './steering.ts'
import type { Night, SavedNight } from './model.ts'
import type { KeepAwakeHost } from './keep-awake.ts'
import { createNightRuntime } from './runtime.ts'
import { reportSubject } from './subject.ts'
import { saveRecord, type RecordContent } from './records.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { readSettingsFile } from '#settings/file.ts'
import { readSettings } from '#settings/store.ts'
import { nightPage, type HypnosPage, type HypnosPageState } from './page.ts'
import { nightCatchUp } from './catch-up.ts'
import { markOpened, readOpened, OPENED_WARNING } from './opened.ts'
import { saveNightMilestones } from './milestones.ts'

export const NIGHT_CONTEXT_ENDED = '<othrys-hypnos>Hypnos is not active for this workspace. Ordinary instructions apply.</othrys-hypnos>'

const MAX_TIMER_MS = 2_147_483_647
const running = new Map<string, HypnosService>()

interface HypnosService {
  invalidate(): void
  pages(): Record<string, HypnosPageState>
  page({ polis }: { polis: string }): HypnosPage
  subscribe({ changed }: { changed(): void }): () => void
  context({
    polis,
  }: {
    polis: string
  }): string
  change({
    polis,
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
    opened,
    meta,
  }: NightSelection & {
    opened?: boolean
    meta?: Meta
  }): Promise<Record<string, unknown>>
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
  polis: string
  meta: Meta
  start?: boolean
  end?: boolean
  wakeAt?: string
  note?: string
  rules?: string
  applyRules?: boolean
  expectedNight?: string
}

export function nightContext({
  polis,
}: {
  polis: string
}): string {
  return running.get(othrysHome())?.context({
    polis,
  }) ?? ''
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
  const milestoneDeliveries = new Map<string, Promise<void>>()
  const publishedMilestones = new Set<string>()

  const recovery = createNightRecovery({
    nights,
    issues,
  })
  const workspaceIssues = recovery.relevant
  const latest = ({ workspaceId }: { workspaceId?: string }) =>
    nights.findLast(saved => saved.night.workspaceId === workspaceId)
  const reconcile = ({
    freshNightId,
    retryProtection,
  }: {
    freshNightId?: string
    retryProtection?: boolean
  } = {}) => runtime.reconcile({
    nights: nights.filter(saved => latest({ workspaceId: saved.night.workspaceId }) === saved
      && !workspaceIssues({ workspaceId: saved.night.workspaceId }).length)
      .map(saved => saved.night),
    freshNightId,
    retryProtection,
    recoveredWorkspaces: recovery.endedWorkspaces().filter(workspaceId =>
      !latest({ workspaceId }) && !workspaceIssues({ workspaceId }).length),
  })
  const transition = ({ saved }: { saved: SavedNight }) =>
    saved.events.findLast(event => event.type === 'started' || event.type === 'ended' || event.type === 'instructions' || event.type === 'wake-changed')!

  const flushMilestones = () => {
    if (closed) {
      return
    }

    for (const saved of nights) {
      const recipients = new Set(saved.events.flatMap(event => event.recipients))
      recipients.add(saved.night.titanId)

      for (const titanId of recipients) {
        const phase = saved.night.endedAt ? 'end' : 'start'
        const key = `${saved.night.id}:${phase}:${titanId}`

        if (publishedMilestones.has(key) || milestoneDeliveries.has(key)) {
          continue
        }

        let finished!: () => void
        const pending = new Promise<void>(resolve => finished = resolve)
        milestoneDeliveries.set(
          key,
          pending,
        )
        background({
          name: 'hypnos.milestones',
          context: { titanId },
          run: async () => {
            try {
              if (!closed) {
                const savedMarkers = await saveNightMilestones({
                  saved,
                  titanId,
                })

                if (savedMarkers) {
                  publishedMilestones.add(key)
                }
              }
            } finally {
              milestoneDeliveries.delete(key)
              finished()
            }
          },
        })
      }
    }
  }

  const flushNotices = () => {
    flushMilestones()

    if (closed) {
      return
    }

    for (const saved of nights) {
      if (latest({ workspaceId: saved.night.workspaceId }) !== saved) {
        continue
      }

      if (workspaceIssues({ workspaceId: saved.night.workspaceId }).length) {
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
                current: () => latest({ workspaceId: saved.night.workspaceId }) === saved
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
      const errors = workspaceIssues({ workspaceId: saved.night.workspaceId })

      const latestNight = latest({ workspaceId: saved.night.workspaceId }) === saved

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
          recipients: nightRecipients({ workspaceId: saved.night.workspaceId }),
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
    const next = nights.filter(saved => latest({ workspaceId: saved.night.workspaceId }) === saved
      && !saved.night.endedAt
      && !workspaceIssues({ workspaceId: saved.night.workspaceId }).length)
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
    const workspace = nightId ? undefined : nightWorkspace({ polis: subject.polis })

    if (!nightId) {
      const errors = workspaceIssues({ workspaceId: workspace?.id })

      if (errors.length) {
        throw unreadable({ issues: errors })
      }
    }

    const saved = nightId
      ? nights.find(candidate => candidate.night.id === nightId)
      : latest({ workspaceId: workspace?.id })

    if (!saved) {
      throw new UsageError({
        message: 'No saved night matches this report',
        fix: 'pass --night with a saved night ID, or start a night in the task’s workspace',
      })
    }

    return {
      saved,
      subject,
    }
  }

  const readRules = new Map<string, string>()
  let cachedPages: Record<string, HypnosPageState> = {}
  let cachedWork = ''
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
    page: ({ polis }) => {
      const workspace = nightWorkspace({ polis })
      const errors = workspaceIssues({ workspaceId: workspace.id })

      if (errors.length) {
        throw unreadable({ issues: errors })
      }

      const night = latest({ workspaceId: workspace.id })?.night

      const opened = night ? readOpened({ night }) : null
      const page = nightPage({
        polis,
        workspace,
        night,
        unopenedNight: night?.endedAt && !opened?.openedAt ? night.id : null,
        epoch,
        revision,
        facts: runtime.view({
          night,
          workspaceId: workspace.id,
        }),
      })
      const provisional = `polis:${polis}`
      const key = workspace.id ?? provisional
      const previousRules = readRules.get(key) ?? readRules.get(provisional)

      if (workspace.id) {
        readRules.delete(provisional)
      }

      readRules.set(
        key,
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
      const sources = Object.keys(readSettingsFile().document.titans).map(titanId => {
        try {
          return [
            titanId,
            loadTitan({ titanId }).state.seq,
          ]
        } catch {
          return [
            titanId,
            null,
          ]
        }
      })
      const workRevision = JSON.stringify([
        settingsRevision,
        sources,
      ])
      const sameWork = cachedWork === workRevision

      if (cachedRevision === revision && cachedSettings === settingsRevision && sameWork) {
        return cachedPages
      }

      const workspaces = new Map<string, HypnosPageState>()
      const pages: Record<string, HypnosPageState> = {}

      for (const [
        titanId,
        titan,
      ] of Object.entries(readSettingsFile().document.titans)) {
        const polis = titan.polis ?? DEFAULT_POLIS
        let page = workspaces.get(polis)

        if (!page) {
          try {
            page = {
              ...service.page({ polis }),
              workRevision,
            }
          } catch (error) {
            page = {
              available: false,
              polis,
              error: error instanceof Error ? error.message : String(error),
            }
          }

          workspaces.set(
            polis,
            page,
          )
        }

        pages[titanId] = page
      }

      cachedPages = pages
      cachedRevision = revision
      cachedSettings = settingsRevision
      cachedWork = workRevision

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

        const receipt = saveRecord({
          night: saved.night,
          taskId: subject.taskId,
          titanId: subject.titanId,
          meta,
          content,
        })

        if (!receipt.duplicate) {
          changed()
        }

        return receipt
      },
    }),
    catchUp: async ({
      titanId,
      task,
      nightId,
      opened = false,
      meta,
    }) => {
      const snapshot = await serialize({
        run: () => {
          const { saved } = selectNight({
            titanId,
            task,
            nightId,
          })

          if (opened && !saved.night.endedAt) {
            throw new UsageError({
              message: 'This night is still active',
              fix: 'end the night before marking its catch-up opened',
            })
          }

          return structuredClone(saved)
        },
      })

      const projected = await nightCatchUp({
        saved: snapshot,
        now: new Date().toISOString(),
      })
      const caught = {
        ...projected,
        coverage: runtime.view({
          night: snapshot.night,
          workspaceId: snapshot.night.workspaceId,
        }),
      }

      if (!opened || !meta) {
        return caught
      }

      const receipt = await serialize({
        run: () => {
          const receipt = markOpened({
            night: snapshot.night,
            titanId,
            meta,
          })

          if (receipt.changed) {
            changed()
          }

          return receipt
        },
      })

      return {
        ...caught,
        openedAt: receipt.openedAt,
        warnings: [
          ...new Set([
            ...caught.warnings.filter(warning => warning !== OPENED_WARNING),
            ...receipt.warnings,
          ]),
        ],
      }
    },
    context: ({
      polis,
    }) => {
      const unreadableNotice = '<othrys-hypnos>The saved Hypnos state for this workspace is unreadable. Do not assume that its night has ended or invent its instructions; report the saved-night error.</othrys-hypnos>'
      let id: string | undefined

      try {
        ({ id } = nightWorkspace({ polis }))
      } catch (error) {
        if (error instanceof TitanError) {
          return unreadableNotice
        }

        throw error
      }

      if (workspaceIssues({ workspaceId: id }).length) {
        return unreadableNotice
      }

      const night = latest({ workspaceId: id })?.night

      if (!night || night.endedAt) {
        return ''
      }

      return `<othrys-hypnos night="${night.id}" instructions="${night.instructionVersion}">\nHypnos is active until ${night.wakeAt}. These instructions apply only to this night, above ordinary remembered preferences. They grant no new authority.\nRecord decisions with othrys hypnos --night ${night.id} --decision "what" --why "why" --effect "owner effect" --alternatives "options and trade-offs" --event-id <stable-id>. Record results with --night ${night.id} --result "what is done or its state" --proof "link or evidence" --state open --event-id <stable-id>; use --state done only when done. Missing fields are saved and named in the receipt. Use --task for another task; late reports keep this --night ID.\nWorkspace night rules:\n${night.rules}\n${night.note ? `Tonight only, taking precedence:\n${night.note}\n` : ''}</othrys-hypnos>`
    },
    checkDue: () => {
      if (closed) {
        return Promise.resolve()
      }

      const next = changes.then(async () => {
        const expired = expire()
        const runtimeChanged = await reconcile({ retryProtection: true })
        arm()
        flushNotices()

        if (expired || runtimeChanged) {
          changed()
        }
      })
      changes = next.catch(() => undefined)

      return next
    },
    change: ({
      polis,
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

        let workspace = nightWorkspace({ polis })
        const repeatedRecovery = recovery.repeated({ id: meta.id })
        const repeatedNight = meta.id
          ? nights.find(candidate =>
            candidate.events.some(event => event.id === meta.id))
          : undefined
        const currentNight = latest({ workspaceId: workspace.id })?.night
        const alreadyRunning = currentNight !== undefined
          && !currentNight.endedAt
          && currentNight.wakeAt > new Date().toISOString()
        const actionSeen = repeatedRecovery || repeatedNight

        const joinsActiveNight = start && alreadyRunning
        const differentNight = expectedNight !== undefined && expectedNight !== (currentNight?.id ?? 'none')

        if (!actionSeen && differentNight && !joinsActiveNight) {
          throw new UsageError({
            message: 'This workspace has a different night now',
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

        if (!actionSeen && startsNight && !workspace.rules.trim()) {
          throw new UsageError({
            message: 'No saved night rules for this workspace',
            fix: 'write its Markdown night rules before starting Hypnos',
          })
        }

        const pendingErrors = workspaceIssues({ workspaceId: workspace.id })

        if (!actionSeen && !workspace.id && (start || end && pendingErrors.length > 0)) {
          workspace = nightWorkspace({
            polis,
            create: true,
          })
        }

        const errors = workspaceIssues({ workspaceId: workspace.id })
        const cleared = (start || end) && !actionSeen ? recovery.clear({
          workspaceId: workspace.id,
          meta,
        }) : false

        if (errors.length && !cleared) {
          throw unreadable({ issues: errors })
        }

        const expired = expire()
        const changesNight = start || end || applyRules
        const editsText = wakeAt !== undefined || note !== undefined || rules !== undefined

        const ordinaryRead = !changesNight && !editsText && !expired

        if (ordinaryRead && !runtime.hasFailedHolds()) {
          return service.page({ polis })
        }

        if (rules !== undefined) {
          saveNightRules({
            polis,
            text: rules,
          })
        }

        const updated = nightWorkspace({ polis })
        let saved = latest({ workspaceId: updated.id })
        const repeated = repeatedNight
        const repeatedWorkspace = repeated?.night.workspaceId ?? repeatedRecovery?.workspaceId

        if (actionSeen && repeatedWorkspace !== updated.id) {
          throw new UsageError({
            message: 'This action ID belongs to another workspace',
            fix: 'use a different action ID',
          })
        }

        const active = saved && !saved.night.endedAt ? saved : undefined
        const id = meta.id ?? randomUUID()
        let freshNightId: string | undefined

        if (!actionSeen && start && !active) {
          const workspaceId = nightWorkspace({
            polis,
            create: true,
          }).id!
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
            workspaceId,
            titanId,
            actor: meta.actor,
            startedAt: at,
            wakeAt: new Date(wake).toISOString(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            rules: updated.rules,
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
              recipients: nightRecipients({ workspaceId: night.workspaceId }),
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
              recipients: nightRecipients({ workspaceId: active.night.workspaceId }),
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
              recipients: nightRecipients({ workspaceId: active.night.workspaceId }),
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
              recipients: nightRecipients({ workspaceId: active.night.workspaceId }),
              type: 'instructions',
              rules: applyRules ? updated.rules : active.night.rules,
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
          const workspaceId = nightWorkspace({
            polis,
            create: true,
          }).id!
          recovery.end({
            workspaceId,
            meta,
          })
        } else if (!actionSeen && (end || applyRules || changesWake || note !== undefined)) {
          throw new UsageError({
            message: 'This workspace has no active night',
            fix: 'start Hypnos before changing tonight’s instructions',
          })
        }

        const holdsChanged = await reconcile({ freshNightId })
        arm()
        flushNotices()

        if (!ordinaryRead || holdsChanged) {
          changed()
        }

        return service.page({ polis })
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
      await Promise.all([
        ...deliveries.values(),
        ...milestoneDeliveries.values(),
      ])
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
  flushMilestones()

  return service
}
