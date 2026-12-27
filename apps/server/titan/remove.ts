import { git } from '#projects/git.ts'
import { inform } from '#cli/command-notices.ts'
import { copyFingerprint, removalWork } from './removal-work.ts'
import { titanPool, protectedCopiesFolder, removeTitanPool } from '#projects/remove-pool.ts'
import { requestEnv } from '#cli/request-context.ts'
import { existsSync } from 'node:fs'
import { parse, WRITE, required, meta, type Output } from '#cli/cli-support.ts'
import type { Meta } from '#cli/command-meta.ts'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { titanRemoval } from '#app/server-state.ts'
import { TitanError } from '#store/errors.ts'
import { checkCopy, removeCopy } from '#projects/copy-check.ts'
import { titanConfig } from './config.ts'
import { readSettingsFile, updateSettingsFile } from '#settings/file.ts'
import { titanEvent } from './titan.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'

const removing = new Set<string>()

function requireRemovalIdle() {
  if (removing.size > 0) {
    throw new TitanError({
      message: 'A Titan is already being removed',
      code: 'CONFLICT',
    })
  }
}

function removalTarget({
  id,
  caller,
}: {
  id: string
  caller: string
}) {
  const ids = titanIds()

  if (!ids.includes(id)) {
    throw new TitanError({
      message: `Unknown Titan: ${id}`,
      code: 'NOT_FOUND',
    })
  }

  const state = loadTitan({ titanId: id }).state

  if (id === caller) {
    inform({
      reason: 'Removing the caller’s Titan; its agent will stop',
      clear: 'Open another Titan in the UI',
    })
  }

  return state
}

function isLast({ id }: { id: string }) {
  const staying = titanIds().filter(titanId =>
    !loadTitan({ titanId }).state.config?.removing)

  return staying.length === 1 && staying[0] === id
}

const settledCommandCopy = ({ copy }: { copy: NonNullable<Card['copy']> }) =>
  copy.via === 'command' && copy.state === 'removed'

async function prepareRemoval({
  id,
  state,
}: {
  id: string
  state: TitanState
}) {
  const copies = removalCopies({
    id,
    state,
  })
  const pool = await titanPool({ titanId: id })
  const cards = Object.values(state.cards)
  const previousCopies = cards.flatMap(card => card.copy && !settledCommandCopy({ copy: card.copy })
    ? [card.copy.path] : [])
  const recorded = new Set(previousCopies)
  const paths = new Set([
    ...recorded,
    ...pool.slots.map(slot => slot.path),
  ])

  const records = new Map<string, typeof cards[number]>()

  for (const path of paths) {
    const candidates = cards.filter(card => card.copy?.path === path).sort((
      left,
      right,
    ) => right.updatedSeq - left.updatedSeq)
    let selected = candidates.find(card => card.copy?.state !== 'removed')

    if (!selected && existsSync(path)) {
      const branch = await git({
        cwd: path,
        args: [
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ],
      })

      if (branch.ok) {
        selected = candidates.find(card => card.copy?.branch === branch.out.trim())
      }
    }

    if (selected) {
      records.set(
        path,
        selected,
      )
    }
  }

  return {
    copies,
    pool,
    recorded: new Set(records.keys()),
    paths,
    records,
  }
}

function removalCopies({
  id,
  state,
}: {
  id: string
  state: TitanState
}) {
  const cards = Object.values(state.cards)
  const copies = cards.flatMap(card => card.copy?.via === 'worktree' && card.copy.state !== 'removed'
    ? [card.copy] : [])

  for (const copy of copies) {
    if (!existsSync(copy.path)) {
      continue
    }

    protectedCopiesFolder({
      titanId: id,
      root: copy.path,
      preserveSurvivors: false,
    })
  }

  return copies
}

async function replaceLastTitan({
  id,
  state,
  actor,
}: {
  id: string
  state: TitanState
  actor: Meta
}) {
  const replace = titanRemoval.replace

  if (!replace) {
    throw new TitanError({
      message: 'Titan removal requires the running server',
      code: 'NOT_RUNNING',
    })
  }

  const freshId = await replace({ polis: readSettingsFile().document.titans[id]?.polis })
  const titan = state.config?.titan
  const agent = titan?.loan?.earlier ?? titan?.agent

  if (agent) {
    await withWriter({
      titanId: freshId,
      fn: ({ writer }) => {
        const config = titanConfig({
          state: writer.state,
          id: freshId,
        })
        const chosen = titanEvent({
          state: writer.state,
          meta: actor,
          cardId: '$all',
          change: {
            type: 'titan.configured',
            data: {
              ...config,
              titan: {
                ...config.titan,
                agent,
              },
            },
          },
        })

        if ('event' in chosen) {
          writer.append({ event: chosen.event })
        }
      },
    })
  }

  inform({
    reason: 'Removing the last Titan; a fresh, empty one takes its place',
    clear: `Open Titan ${freshId} in the UI`,
  })
}

const holdsWork = ({ card }: { card: Card }) =>
  `${card.id} “${card.title}” in ${card.copy?.path}`

export async function removeTitanCommand({ args }: { args: string[] }): Promise<Output> {
  const {
    values,
    positionals,
    titanId: selectedTitan,
  } = parse({
    args,
    options: WRITE,
    positionals: 2,
  })
  const titanId = requestEnv().OTHRYS_TITAN ?? selectedTitan
  const id = required({
    value: positionals[1],
    what: 'Titan id',
  })
  const state = removalTarget({
    id,
    caller: titanId,
  })
  const actor = meta({ values })
  const plan = await prepareRemoval({
    id,
    state,
  })
  const recordedWork = await removalWork({ paths: plan.paths })

  const unlanded: Card[] = []

  for (const card of plan.records.values()) {
    const copy = card.copy

    if (copy) {
      const check = await checkCopy({
        card,
        copy,
      })

      if (!check.gone && (!check.clean || !check.landed)) {
        unlanded.push(card)
      }
    }
  }

  if (unlanded.length) {
    throw new TitanError({
      message: `Cards with unlanded work: ${unlanded.map(card => holdsWork({ card })).join('; ')}`,
      code: 'CONFLICT',
      help: ['Land or discard the work of each card before removing this Titan'],
    })
  }

  const unknown = plan.pool.slots.find(slot => !plan.recorded.has(slot.path))

  if (unknown) {
    throw new TitanError({
      message: `Copy ${unknown.path} has no recorded landing proof`,
      code: 'CONFLICT',
      help: ['This slot has no matching task record; inspect and remove it manually after landing its work'],
    })
  }

  requireRemovalIdle()

  if (!titanRemoval.close) {
    throw new TitanError({
      message: 'Titan removal requires the running server',
      code: 'NOT_RUNNING',
    })
  }

  // Refuses an unsafe copies folder or unreadable worktrees before the removal fence is written.
  await prepareRemoval({
    id,
    state,
  })
  requireRemovalIdle()
  removing.add(id)

  try {
    if (isLast({ id })) {
      await replaceLastTitan({
        id,
        state,
        actor,
      })
    }

    await withWriter({
      titanId: id,
      removal: true,
      fn: ({ writer }) => {
        const pending = titanEvent({
          state: writer.state,
          meta: actor,
          cardId: '$all',
          change: {
            type: 'titan.configured',
            data: {
              ...titanConfig({
                state: writer.state,
                id,
              }),
              removing: true,
              removalWork: recordedWork,
            },
          },
        })

        if ('event' in pending) {
          writer.append({ event: pending.event })
        }
      },
    })
  } finally {
    removing.delete(id)
  }

  return finishTitanRemoval({ id })
}

export async function finishTitanRemoval({ id }: { id: string }): Promise<Output> {
  const state = loadTitan({ titanId: id }).state

  if (!state.config?.removing || state.config.removed) {
    return { removed: id }
  }

  const actor = {
    actor: 'othrys',
    at: new Date().toISOString(),
  }

  requireRemovalIdle()

  const close = titanRemoval.close

  if (!close) {
    throw new TitanError({
      message: 'Titan removal requires the running server',
      code: 'NOT_RUNNING',
    })
  }

  const approvedWork = state.config.removalWork

  const refuseChangedWork = async () => {
    await withWriter({
      titanId: id,
      removal: true,
      fn: ({ writer }) => {
        const decision = titanEvent({
          state: writer.state,
          meta: actor,
          cardId: '$all',
          change: {
            type: 'titan.configured',
            data: {
              ...titanConfig({
                state: writer.state,
                id,
              }),
              removing: false,
              removalWork: undefined,
            },
          },
        })

        if ('event' in decision) {
          writer.append({ event: decision.event })
        }
      },
    })

    throw new TitanError({
      message: 'Checkout work changed; land its new work and run titan remove again',
      code: 'CONFLICT',
    })
  }

  let records: Awaited<ReturnType<typeof prepareRemoval>>['records'] = new Map()

  const verify = async ({ path }: { path: string }) => {
    const fingerprint = await copyFingerprint({ path })

    if (fingerprint !== undefined && approvedWork?.[path] !== fingerprint) {
      await refuseChangedWork()
    }

    if (fingerprint === undefined) {
      return
    }

    const card = records.get(path)

    if (!card?.copy) {
      await refuseChangedWork()

      return
    }

    const check = await checkCopy({
      card,
      copy: card.copy,
    })
    const checked = await copyFingerprint({ path })

    if ((!check.gone && (!check.clean || !check.landed)) || checked !== fingerprint) {
      await refuseChangedWork()
    }
  }

  removing.add(id)

  try {
    await close({ titanId: id })
    const plan = await prepareRemoval({
      id,
      state,
    })

    records = plan.records

    if (!approvedWork) {
      await refuseChangedWork()
    }

    // Every checkout is checked before the first deletion, so a changed one leaves the others in place.
    for (const path of plan.paths) {
      await verify({ path })
    }

    for (const copy of plan.copies) {
      protectedCopiesFolder({ titanId: id })

      if (!existsSync(copy.path)) {
        continue
      }

      await verify({ path: copy.path })
      protectedCopiesFolder({
        titanId: id,
        root: copy.path,
        preserveSurvivors: false,
      })

      const failure = await removeCopy({
        copy,
        force: false,
      })

      if (failure) {
        throw new TitanError({
          message: `${copy.path}: ${failure}`,
          code: 'CONFLICT',
        })
      }
    }

    await removeTitanPool({
      titanId: id,
      verify,
    })

    await withWriter({
      titanId: id,
      removal: true,
      fn: ({ writer }) => {
        updateSettingsFile({
          meta: actor,
          update: ({ document }) => {
            for (const project of Object.values(document.projects)) {
              project.titans = project.titans.filter(titan => titan !== id)
            }

            delete document.titans[id]

            return document
          },
        })

        const decision = titanEvent({
          state: writer.state,
          meta: actor,
          cardId: '$all',
          change: {
            type: 'titan.configured',
            data: {
              ...titanConfig({
                state: writer.state,
                id,
              }),
              removed: true,
              removing: false,
              removalWork: undefined,
            },
          },
        })

        if ('event' in decision) {
          writer.append({ event: decision.event })
        }
      },
    })

    return { removed: id }
  } finally {
    removing.delete(id)

    titanRemoval.finished?.({ titanId: id })
  }
}
