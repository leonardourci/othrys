import type { Command } from '#web-app/connection.ts'
import type { Candidate } from '#workers/dispatch-config.ts'
import type { DispatchDocument } from '#workers/dispatch-check.ts'
import { levelSetting, type LevelName } from '#workers/levels.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useStartsNow } from './use-starts-now.ts'
import { DISPATCH_CHANGED, showingAfter, useDispatchDocument, useTitanDispatch } from '#web-workers/heads-dispatch.ts'

export const levelIn = ({
  document,
  level,
}: {
  document: DispatchDocument
  level: LevelName
}) => levelSetting({
  dispatch: document,
  level,
})

const REVISION_CONFLICT = 'REVISION_CONFLICT'

type BuildPatch = ({ document }: { document: DispatchDocument }) => Record<string, unknown>

export function useLevels({
  command,
  notify,
}: {
  command: Command
  notify({ text }: { text: string }): void
}) {
  const {
    snapshot,
    resource,
  } = useDispatchDocument({ command })
  const { effective } = useTitanDispatch({ command })
  const saved = snapshot.view
  const starts = useStartsNow({
    command,
    document: saved?.document,
    ready: !!saved,
  })

  const send = async ({ build }: { build: BuildPatch }) => {
    const state = resource.snapshot()

    if (!state.view) {
      return
    }

    const patch = build({ document: state.view.document })
    const revision = state.confirmed?.revision ?? state.view.revision

    await resource.write({
      command: showingAfter({ command }),
      name: 'rule',
      args: [
        'apply',
        '--json',
        JSON.stringify({
          version: 1,
          expected: { revision },
          patch,
        }),
        '--event-id',
        crypto.randomUUID(),
      ],
      patch,
      targets: ['dispatch'],
    })
  }

  const sendAgainOnNewer = async ({ build }: { build: BuildPatch }) => {
    await resource.refresh({
      command,
      name: 'rule',
      args: ['show'],
    })
    await send({ build })
  }

  const write = async ({ build }: { build: BuildPatch }) => {
    try {
      try {
        await send({ build })
      } catch (error) {
        if (!(error instanceof CommandFailure) || error.code !== REVISION_CONFLICT) {
          throw error
        }

        await sendAgainOnNewer({ build })
      }

      window.dispatchEvent(new Event(DISPATCH_CHANGED))
    } catch (error) {
      if (!(error instanceof CommandFailure)) {
        throw error
      }

      notify({ text: error.message })
    }
  }

  const editModels = ({
    level,
    edit,
  }: {
    level: LevelName
    edit({ models }: { models: Candidate[] }): Candidate[]
  }) => write({
    build: ({ document }) => {
      const current = levelIn({
        document,
        level,
      })

      const models = edit({ models: current.models })

      return {
        levels: {
          [level]: models.length ? {
            effort: current.effort,
            models,
          } : null,
        },
      }
    },
  })

  // A model moved to another level leaves one and joins the other in a single write, so a refusal changes neither.
  const moveModel = ({
    from,
    index,
    to,
    before,
  }: {
    from: LevelName
    index: number
    to: LevelName
    before?: number
  }) => write({
    build: ({ document }) => {
      const source = levelIn({
        document,
        level: from,
      })
      const target = levelIn({
        document,
        level: to,
      })
      const moved = source.models[index]

      if (!moved) {
        return { levels: {} }
      }

      const joined = [...target.models]
      joined.splice(
        before ?? joined.length,
        0,
        moved,
      )
      const left = source.models.filter((
        _,
        at,
      ) => at !== index)

      return {
        levels: {
          [from]: left.length ? {
            effort: source.effort,
            models: left,
          } : null,
          [to]: {
            effort: target.effort,
            models: joined,
          },
        },
      }
    },
  })

  const setEffort = ({
    level,
    effort,
  }: {
    level: LevelName
    effort: string
  }) => write({
    build: ({ document }) => ({
      levels: {
        [level]: {
          models: levelIn({
            document,
            level,
          }).models,
          effort,
        },
      },
    }),
  })

  return {
    document: saved?.document,
    effective,
    now: starts?.levels,
    nowError: starts?.error,
    editModels,
    moveModel,
    setEffort,
  }
}

export type Levels = ReturnType<typeof useLevels>
