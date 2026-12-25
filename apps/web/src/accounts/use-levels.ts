import type { Command } from '#web-connection/connection.ts'
import type { HelperSetting } from '#settings/model.ts'
import type { Candidate } from '#accounts/dispatch-config.ts'
import type { DispatchDocument } from '#accounts/dispatch-check.ts'
import { levelSetting, type LevelName } from '#accounts/levels.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useStarts } from './dispatch-resource.ts'
import { startsNow } from './starts-now.ts'
import { showingAfter, useDispatchDocument, useTitanDispatch } from './heads-dispatch.ts'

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

interface Pair {
  a: Candidate
  b: Candidate
}

export const sameModel = ({
  a,
  b,
}: Pair) => a.harness === b.harness && a.model === b.model

export const sameEntry = ({
  a,
  b,
}: Pair) => sameModel({
  a,
  b,
}) && (a.account ?? '') === (b.account ?? '')

export interface ChipPlace {
  level: LevelName
  index: number
  model: Candidate
}

// Another page or agent may have changed the level since the chip was drawn, so its position can hold another model.
export function indexOfChip({
  models,
  chip,
}: {
  models: Candidate[]
  chip: ChipPlace
}): number {
  const drawnAt = models[chip.index]
  const index = drawnAt && sameEntry({
    a: drawnAt,
    b: chip.model,
  }) ? chip.index : models.findIndex(model => sameEntry({
      a: model,
      b: chip.model,
    }))

  if (index < 0) {
    throw new CommandFailure({
      message: `${chip.model.model ?? chip.model.harness} is no longer in ${chip.level}, so nothing changed`,
      code: 'NOT_FOUND',
    })
  }

  return index
}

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
  } = useDispatchDocument()
  const { effective } = useTitanDispatch({ command })
  const starts = useStarts({ titanId: command.titanId })
  const saved = snapshot.view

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
    } catch (error) {
      if (!(error instanceof CommandFailure)) {
        throw error
      }

      notify({ text: error.message })
    }
  }

  const saveHelper = ({ helper }: { helper: HelperSetting }) => write({ build: () => ({ helper }) })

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

  const moveModel = ({
    chip,
    to,
    before,
  }: {
    chip: ChipPlace
    to: LevelName
    before?: Candidate
  }) => write({
    build: ({ document }) => {
      const source = levelIn({
        document,
        level: chip.level,
      })
      const index = indexOfChip({
        models: source.models,
        chip,
      })
      const left = source.models.filter((
        _,
        at,
      ) => at !== index)
      const target = levelIn({
        document,
        level: to,
      })
      const joined = [...to === chip.level ? left : target.models]
      const landing = before ? joined.findIndex(model => sameEntry({
        a: model,
        b: before,
      })) : -1
      joined.splice(
        landing < 0 ? joined.length : landing,
        0,
        source.models[index],
      )

      return {
        levels: {
          [chip.level]: left.length ? {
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

  return {
    document: saved?.document,
    effective,
    now: starts && saved && startsNow({
      levels: starts,
      document: saved.document,
    }),
    saveHelper,
    editModels,
    moveModel,
  }
}

export type Levels = ReturnType<typeof useLevels>
