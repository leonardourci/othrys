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
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { Choices } from '#web-shared/ui/add-menu.tsx'
import { ChipOptions, ChipPicker } from '#web-shared/ui/chip-picker.tsx'
import { Input } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { nextWholeHour, wallPassed } from '#web-shared/time.ts'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import { AgentChip, type AgentChoice } from './agent-chip.tsx'
import { draftOf, previewOf, WhenChips, type WhenDraft } from './when-chips.tsx'
import { sameDefinition } from './resource.ts'

const CLOCK_WATCH_MS = 1000
const PASSED_TIME = 'That time has passed. Choose a later time.'
const NEW_WORKER = 'worker'
const NO_PROJECT = ''
const TITLE_LENGTH = 80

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

  const {
    action,
    title,
  } = schedule
  const saved = {
    ...fresh,
    titanId: schedule.titanId,
    title,
    kind: action.kind,
  }

  if (action.kind === 'reminder') {
    return {
      ...saved,
      text: action.text,
    }
  }

  return {
    ...saved,
    text: action.instructions,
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

const titleOf = ({
  title,
  text,
}: Pick<Work, 'title' | 'text'>) => title.trim() || text.trim().split('\n')[0]!.slice(
  0,
  TITLE_LENGTH,
)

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
    change: ({ text }) => change({ patch: { text } }),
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
        change={({ text }) => change({ patch: { text } })}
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
  save({ schedule }: { schedule: Schedule }): Promise<unknown>
  children?: ReactNode
}) {
  const original = entry?.schedule
  const [
    work,
    setWork,
  ] = useState(() => workOf({
    schedule: original,
    titan: titans.find(titan => titan.id === titanId),
    titanId,
  }))
  const [
    when,
    setWhen,
  ] = useState(() => draftOf({
    when: original?.when,
    timezone,
    start: nextWholeHour({
      now: Date.now(),
      timezone,
    }),
  }))
  const [
    retimed,
    setRetimed,
  ] = useState(!original)
  const [
    chosen,
    setChosen,
  ] = useState(false)
  const [
    passed,
    setPassed,
  ] = useState(false)
  const [
    dirty,
    setDirty,
  ] = useState(false)
  const [
    preview,
    setPreview,
  ] = useState<{
    draft: string
    when?: Schedule['when']
    error?: string
  }>()
  const draft = JSON.stringify(previewOf({ draft: when }))
  const resolved = preview?.draft === draft ? preview : undefined
  const timing = retimed ? resolved?.when : original?.when
  const problem = passed ? PASSED_TIME : retimed && resolved?.error
  const placed = !!original || work.kind === 'reminder' || !!work.project
  const filled = !!work.text.trim() && placed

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

      void command({
        name: 'schedule',
        args: [
          '--preview',
          draft,
        ],
      }).then(
        receipt => show({ result: { when: receipt.when as Schedule['when'] } }),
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
        const placed = resolved?.when?.kind === 'once' ? Date.parse(resolved.when.at) : undefined
        const past = placed === undefined ? wallPassed({
          date: when.date,
          time: when.time,
          now,
          timezone,
        }) : placed <= now
        const over = when.repeat === 'once' && past

        if (over && !original && !chosen) {
          setWhen(current => ({
            ...current,
            ...nextWholeHour({
              now,
              timezone,
            }),
          }))

          return
        }

        setPassed(over && chosen)
      }

      watch()
      const timer = setInterval(
        watch,
        CLOCK_WATCH_MS,
      )

      return () => clearInterval(timer)
    },
    [
      when,
      resolved,
      timezone,
      original,
      chosen,
    ],
  )

  const persist = async () => {
    if (!timing || passed || !filled) {
      return
    }

    const schedule: Schedule = {
      ...original,
      id,
      titanId: work.titanId,
      enabled: original?.enabled ?? true,
      title: titleOf(work),
      when: timing,
      action: actionOf({ work }),
    }

    if (original && sameDefinition({
      left: original,
      right: schedule,
    })) {
      return
    }

    const accepted = await save({ schedule }).then(
      () => true,
      () => false,
    )

    if (accepted) {
      setChosen(false)
    }
  }

  // A saved entry keeps every finished edit by itself, once the server has placed its time.
  useEffect(
    () => {
      if (!original || !dirty || !timing && !problem) {
        return
      }

      setDirty(false)
      void persist()
    },
    [
      dirty,
      timing,
      problem,
    ],
  )

  const commit = () => setDirty(true)

  const choose = ({ patch }: { patch: Partial<Work> }) => {
    setWork(current => ({
      ...current,
      ...patch,
    }))
    commit()
  }

  const retime = ({ patch }: { patch: Partial<WhenDraft> }) => {
    setWhen(current => ({
      ...current,
      ...patch,
    }))
    setChosen(true)
    setRetimed(true)
    commit()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4">
      <WorkChips
        work={work}
        titans={titans}
        command={command}
        change={choose}
      />
      <WorkText
        work={work}
        titan={titans.find(titan => titan.id === work.titanId)}
        change={({ patch }) => setWork(current => ({
          ...current,
          ...patch,
        }))}
        commit={commit}
      />
      <ChipList>
        <WhenChips draft={when} timezone={timezone} change={retime} />
        {!original && (
          <ChipButton
            look="primary"
            className="ml-auto"
            disabled={!timing || !filled || passed}
            onClick={() => void persist()}
          >Create
          </ChipButton>
        )}
      </ChipList>
      {problem && <ErrorBanner role="alert">{problem}</ErrorBanner>}
      {children}
    </div>
  )
}
