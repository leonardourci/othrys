import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SCHEDULES_LABEL } from '#schedules/names.ts'
import type { Schedule } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import type { Command } from '#web-connection/connection.ts'
import { ComposerAdd } from '#web-chat/composer-add.tsx'
import { ComposerField, type ComposerFieldHandle } from '#web-chat/composer-field.tsx'
import { ComposerBar, ComposerFrame } from '#web-chat/composer-ui.tsx'
import { useFieldVoice } from '#web-chat/composer-voice.ts'
import { hasPendingImage } from '#web-chat/draft.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { Choices } from '#web-shared/ui/add-menu.tsx'
import { ChipOptions, ChipPicker } from '#web-shared/ui/chip-picker.tsx'
import { Input } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { nextWholeHour, wallPassed } from '#web-shared/time.ts'
import { useLeave } from '#web-shared/use-leave.ts'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import { AgentChip, type AgentChoice } from './agent-chip.tsx'
import { draftOf, previewOf, WhenChips, type WhenDraft } from './when-chips.tsx'
import { changedFields } from './resource.ts'

const CLOCK_WATCH_MS = 1000
const PASSED_TIME = 'That time has passed. Choose a later time.'
const NEW_WORKER = 'worker'
const NO_PROJECT = ''
const TITLE_LENGTH = 80
const WORDS = [
  'title',
  'text',
]

export interface ScheduleTitan {
  id: string
  name: string
  icon?: string
  projects: {
    name: string
    path?: string
  }[]
}

interface Work extends AgentChoice {
  kind: Schedule['action']['kind']
  titanId: string
  title: string
  text: string
  project: string
}

// What the owner changed and no save has taken yet.
interface Changes {
  work: Partial<Work>
  when?: WhenDraft
}

const titleOf = ({
  title,
  text,
}: Pick<Work, 'title' | 'text'>) => title.trim() || text.trim().split('\n')[0]!.slice(
  0,
  TITLE_LENGTH,
).trim()

function workOf({
  schedule,
  titan,
  titanId,
}: {
  schedule?: Schedule
  titan?: ScheduleTitan
  titanId: string
}): Work {
  const [
    first,
    ...others
  ] = titan?.projects ?? []
  const only = others.length ? undefined : first
  const fresh: Work = {
    kind: first ? 'worker' : 'reminder',
    titanId,
    title: '',
    text: '',
    project: only?.path ?? only?.name ?? NO_PROJECT,
    level: 'medium',
  }

  if (!schedule) {
    return fresh
  }

  const { action } = schedule
  const text = action.kind === 'reminder' ? action.text : action.instructions
  const named = schedule.title !== titleOf({
    title: '',
    text,
  })
  const saved = {
    ...fresh,
    titanId: schedule.titanId,
    title: named ? schedule.title : '',
    text,
    kind: action.kind,
  }

  if (action.kind === 'reminder') {
    return saved
  }

  return {
    ...saved,
    project: action.project ?? NO_PROJECT,
    level: action.level,
    agent: action.agent,
  }
}

function actionOf({ work }: { work: Work }): Schedule['action'] {
  if (work.kind === 'reminder') {
    return {
      kind: 'reminder',
      text: work.text,
    }
  }

  return {
    kind: 'worker',
    instructions: work.text,
    ...work.project ? { project: work.project } : {},
    ...work.level ? { level: work.level } : {},
    ...work.agent ? { agent: work.agent } : {},
  }
}

export function BackToSchedules({ back }: { back(): void }) {
  return <IconButton icon="arrow_left" label={`Back to ${SCHEDULES_LABEL}`} onClick={back} />
}

function WorkChips({
  work,
  titans,
  command,
  change,
}: {
  work: Work
  titans: ScheduleTitan[]
  command: Command
  change({ patch }: { patch: Partial<Work> }): void
}) {
  const { effective } = useTitanDispatch({ command })
  const titan = titans.find(titan => titan.id === work.titanId)
  const [
    query,
    setQuery,
  ] = useState('')
  const message = work.kind === 'reminder'
  const projects = titan?.projects ?? []
  const known = projects.find(({
    name,
    path,
  }) => work.project === name || work.project === path)

  return (
    <ChipList>
      <ChipPicker
        label="Who gets it"
        icon={message ? titan?.icon ?? 'titan' : 'agent'}
        text={message ? titan?.name ?? work.titanId : 'New worker'}
      >
        {({ close }) => (
          <ChipOptions
            label="Who gets it"
            chosen={[message ? work.titanId : NEW_WORKER]}
            options={[
              {
                value: NEW_WORKER,
                label: 'New worker',
                icon: 'agent',
              },
              ...titans.map(({
                id,
                name,
                icon = 'titan',
              }) => ({
                value: id,
                label: name,
                icon,
              })),
            ]}
            choose={({ value }) => {
              change({
                patch: value === NEW_WORKER ? { kind: 'worker' } : {
                  kind: 'reminder',
                  titanId: value,
                },
              })
              close()
            }}
          />
        )}
      </ChipPicker>
      {!message && (
        <ChipPicker
          label="Project"
          icon="project"
          text={known?.name ?? (work.project || 'Choose a project')}
          look={work.project ? 'plain' : 'empty'}
        >
          {({ close }) => (
            <Choices
              field="Search projects"
              items={projects.map(({
                name,
                path,
              }) => ({
                key: path ?? name,
                title: name,
                detail: '',
                icons: ['project'],
              }))}
              query={query}
              filter={query}
              empty="No project matches."
              change={({ query }) => setQuery(query)}
              add={({ key }) => change({ patch: { project: key } })}
              close={close}
            />
          )}
        </ChipPicker>
      )}
      {!message && (
        <AgentChip
          choice={work}
          effective={effective}
          change={({ choice }) => change({
            patch: {
              level: choice.level,
              agent: choice.agent,
            },
          })}
        />
      )}
    </ChipList>
  )
}

function WorkText({
  work,
  titan,
  change,
  commit,
}: {
  work: Work
  titan?: ScheduleTitan
  change({ patch }: { patch: Partial<Work> }): void
  commit(): void
}) {
  const field = useRef<ComposerFieldHandle>(null)
  const frame = useRef<HTMLFormElement>(null)
  const voice = useFieldVoice({
    field,
    scope: frame,
    read: () => work.text,
    // Words that arrive after the form closed have no field left to save them.
    change: ({ text }) => {
      change({ patch: { text } })
      commit()
    },
    surface: 'message',
  })
  const label = work.kind === 'worker' ? 'What should the worker do?' : `Message ${titan?.name ?? 'Titan'}…`

  return (
    <ComposerFrame
      ref={frame}
      // eslint-disable-next-line othrys/object-params -- React owns form event handlers.
      onSubmit={event => event.preventDefault()}
    >
      <Input
        aria-label="Title"
        placeholder="Title"
        className="border-0! bg-transparent! px-2! py-0! text-chat font-bold outline-0!"
        value={work.title}
        onChange={event => change({ patch: { title: event.target.value } })}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            field.current?.input?.focus()
          }
        }}
      />
      <ComposerField
        ref={field}
        standalone={false}
        className="[&_.composer-text]:min-h-24"
        label={label}
        placeholder={label}
        value={work.text}
        change={({ text }) => {
          const typed = text !== work.text

          if (typed) {
            change({ patch: { text } })
          }
        }}
        onBlur={commit}
      />
      <ComposerBar className="justify-end">
        <ComposerAdd
          field={field}
          insert={({ block }) => void field.current?.insertBlock({ block })}
        />
        <VoiceControl voice={voice} label="Dictate" />
      </ComposerBar>
    </ComposerFrame>
  )
}

export function ScheduleEditor({
  entry,
  id,
  titanId,
  titans,
  timezone,
  command,
  save,
  children,
}: {
  entry?: ScheduleView
  id: string
  titanId: string
  titans: ScheduleTitan[]
  timezone: string
  command: Command
  // Everything for a new schedule, only what differs for a saved one.
  save({ fields }: { fields: Partial<Schedule> }): Promise<unknown>
  children?: ReactNode
}) {
  const original = entry?.schedule
  const [
    start,
    setStart,
  ] = useState(() => nextWholeHour({
    now: Date.now(),
    timezone,
  }))
  const [
    changes,
    setChanges,
  ] = useState<Changes>({ work: {} })
  const [
    passed,
    setPassed,
  ] = useState(false)
  const [
    preview,
    setPreview,
  ] = useState<{
    draft: string
    when?: Schedule['when']
    error?: string
  }>()
  // The defaults stay as the form opened, also when the Titan's projects change meanwhile.
  const [fresh] = useState(() => workOf({
    titan: titans.find(titan => titan.id === titanId),
    titanId,
  }))
  const held = useRef(changes)
  const latest = useRef(original)
  latest.current = original
  const placing = useRef<{
    draft: string
    when: Promise<Schedule['when']>
  }>(undefined)
  const saving = useRef<Promise<boolean>>(undefined)
  const waitsForImage = useRef(false)
  const timeDue = useRef(false)
  const [
    creating,
    setCreating,
  ] = useState(false)
  const turns = useRef(0)

  const workWith = ({ changed }: { changed: Partial<Work> }): Work => ({
    ...latest.current ? workOf({
      schedule: latest.current,
      titan: titans.find(titan => titan.id === latest.current?.titanId),
      titanId,
    }) : fresh,
    ...changed,
  })

  const work = workWith({ changed: changes.work })
  const when = changes.when ?? draftOf({
    when: original?.when,
    timezone,
    start,
  })
  const draft = JSON.stringify(previewOf({ draft: when }))
  const resolved = preview?.draft === draft ? preview : undefined
  const retimed = !original || !!changes.when
  const timing = retimed ? resolved?.when : original.when
  const problem = passed ? PASSED_TIME : retimed && resolved?.error

  const complete = ({ work }: { work: Work }) => {
    const savedWithoutProject = original?.action.kind === 'worker' && !original.action.project
    const placed = work.kind === 'reminder' || !!work.project || savedWithoutProject

    return placed && !!work.text.trim() && !hasPendingImage(work)
  }

  const place = ({ draft }: { draft: string }) => {
    if (placing.current?.draft !== draft) {
      placing.current = {
        draft,
        when: command({
          name: 'schedule',
          args: [
            '--preview',
            draft,
          ],
        }).then(
          receipt => receipt.when as Schedule['when'],
          failure => {
            placing.current = undefined
            throw failure
          },
        ),
      }
    }

    return placing.current.when
  }

  useEffect(
    () => {
      if (!retimed) {
        return
      }

      let current = true

      const show = ({ result }: {
        result: {
          when?: Schedule['when']
          error?: string
        }
      }) => {
        if (current) {
          setPreview({
            draft,
            ...result,
          })
        }
      }

      void place({ draft }).then(
        when => show({ result: { when } }),
        failure => show({ result: { error: (failure as Error).message } }),
      )

      return () => {
        current = false
      }
    },
    [
      command,
      draft,
      retimed,
    ],
  )
  useEffect(
    () => {
      const watch = () => {
        const now = Date.now()
        const at = resolved?.when?.kind === 'once' ? Date.parse(resolved.when.at) : undefined
        const past = at === undefined ? wallPassed({
          date: when.date,
          time: when.time,
          now,
          timezone,
        }) : at <= now
        const over = when.repeat === 'once' && past

        if (over && !original && !changes.when) {
          setStart(nextWholeHour({
            now,
            timezone,
          }))

          return
        }

        setPassed(over && !!changes.when)
      }

      watch()
      const timer = setInterval(
        watch,
        CLOCK_WATCH_MS,
      )

      return () => clearInterval(timer)
    },
    [
      draft,
      resolved,
      timezone,
      original,
      changes.when,
    ],
  )

  const hold = ({ next }: { next: Changes }) => {
    held.current = next
    setChanges(next)
  }

  // Lets go of what a save took, so a field changed since then stays the owner's.
  const settle = ({ sent }: { sent: Changes }) => {
    const {
      work,
      when,
    } = held.current
    const kept = Object.entries(work).filter(([
      name,
      value,
    ]) => !(name in sent.work) || value !== sent.work[name as keyof Work])
    hold({
      next: {
        work: Object.fromEntries(kept),
        when: when === sent.when ? undefined : when,
      },
    })
  }

  // The newest call wins, and saves reach the server one after another.
  const persist = async ({ time = true } = {}) => {
    const { work: changed } = held.current
    timeDue.current ||= time
    const chosen = timeDue.current ? held.current.when : undefined
    turns.current += 1
    const turn = turns.current
    waitsForImage.current = hasPendingImage({ text: changed.text ?? '' })
    const drafted = chosen ? JSON.stringify(previewOf({ draft: chosen })) : draft
    const placed = chosen || !original
      ? await place({ draft: drafted }).catch(() => undefined)
      : undefined
    const taken = await saving.current
    const before = latest.current
    const late = placed?.kind === 'once' && Date.parse(placed.at) <= Date.now()
    const when = late ? undefined : placed
    // The words do not wait for a project that is still to be chosen.
    const words = Object.fromEntries(Object.entries(changed)
      .filter(([name]) => WORDS.includes(name)))
    const ready = [
      changed,
      ...before ? [words] : [],
    ].find(changed => complete({ work: workWith({ changed }) }))
    const created = taken && !before
    const nothing = before ? !ready && !when : !ready || !when
    const open = held.current.when || Object.keys(held.current.work).length

    if (turn !== turns.current) {
      return
    }

    timeDue.current = false

    if (created || nothing || !open) {
      return
    }

    const work = workWith({ changed: ready ?? {} })
    const fields = changedFields({
      before,
      after: {
        id,
        titanId: work.titanId,
        enabled: before?.enabled ?? true,
        title: titleOf(work),
        when: when ?? before!.when,
        action: actionOf({ work }),
      },
    })
    const unchanged = !Object.keys(fields).length

    if (!unchanged) {
      saving.current = save({ fields }).then(
        () => true,
        () => false,
      )
    }

    if (unchanged || await saving.current) {
      settle({
        sent: {
          work: ready ?? {},
          when: when && chosen,
        },
      })
    }
  }

  const commit = () => {
    if (latest.current) {
      void persist()
    }
  }

  const type = ({ patch }: { patch: Partial<Work> }) => {
    const { work } = held.current
    const uploading = hasPendingImage({ text: work.text ?? '' })
    hold({
      next: {
        ...held.current,
        work: {
          ...work,
          ...patch,
        },
      },
    })

    if (uploading && waitsForImage.current && !hasPendingImage({ text: held.current.work.text ?? '' })) {
      void persist({ time: false })
    }
  }

  const choose = ({ patch }: { patch: Partial<Work> }) => {
    type({ patch })
    commit()
  }

  const retime = ({ patch }: { patch: Partial<WhenDraft> }) => hold({
    next: {
      ...held.current,
      when: {
        ...held.current.when ?? when,
        ...patch,
      },
    },
  })

  useLeave({ run: commit })

  return (
    <div inert={creating} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4">
      <WorkChips
        work={work}
        titans={titans}
        command={command}
        change={choose}
      />
      <WorkText
        work={work}
        titan={titans.find(titan => titan.id === work.titanId)}
        change={type}
        commit={commit}
      />
      <ChipList>
        <WhenChips
          draft={when}
          timezone={timezone}
          change={retime}
          commit={commit}
        />
        {!original && (
          <ChipButton
            look="primary"
            className="ml-auto"
            disabled={!timing || !complete({ work }) || passed}
            onClick={() => {
              setCreating(true)
              void persist().finally(() => setCreating(false))
            }}
          >Create
          </ChipButton>
        )}
      </ChipList>
      {problem && <ErrorBanner role="alert">{problem}</ErrorBanner>}
      {children}
    </div>
  )
}
