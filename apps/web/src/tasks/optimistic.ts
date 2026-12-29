import { newTaskRank, taskRank, firstArrangement, joinsHandOrder } from '#tasks/order.ts'
import { TitanError } from '#store/errors.ts'
import type { TitanState } from '#store/model.ts'
import type { Card, TaskReminder } from '#tasks/model.ts'
import { reminderRepeat } from '#tasks/reminders.ts'
import type { AgentConfig } from '#workers/model.ts'
import { knownHarness } from '#agents/providers.ts'
import { titanConfig } from '#titan/config.ts'
import { savedView } from '#preferences/view.ts'
import { projectFolderName } from '#projects/folder-name.ts'

export interface Edit {
  name: string
  args: string[]
}

export function argument({
  args,
  flag,
}: {
  args: string[]
  flag: string
}): string | undefined {
  const inline = args.find(value => value.startsWith(`${flag}=`))

  return inline ? inline.slice(flag.length + 1)
    : args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
}

export function optimisticState({
  state,
  edit: {
    name,
    args,
  },
}: {
  state: TitanState
  edit: Edit
}): TitanState {
  const option = ({ flag }: { flag: string }) => argument({
    args,
    flag,
  })
  const config = titanConfig({ state })
  const [
    action,
    ref,
  ] = args
  const taskRef = ref ?? ''
  const card = state.cards[taskRef] ?? state.cards[state.keys[taskRef] ?? '']
  const update = ({ patch }: { patch: Partial<NonNullable<typeof card>> }) => card
    ? {
      ...state,
      cards: {
        ...state.cards,
        [card.id]: {
          ...card,
          ...patch,
        },
      },
    } : state

  if (name === 'pause' || name === 'resume') {
    const task = option({ flag: '--task' })
    const project = option({ flag: '--project' })
    const id = option({ flag: '--event-id' })

    if (!id) {
      return state
    }

    const pause = name === 'resume' ? undefined : {
      id,
      reason: 'Stopped by you',
      actor: 'web',
      at: new Date().toISOString(),
    }

    if (task) {
      const card = state.cards[state.keys[task] ?? task]

      return card ? {
        ...state,
        cards: {
          ...state.cards,
          [card.id]: {
            ...card,
            pause,
          },
        },
      } : state
    }

    if (project) {
      let projects = { ...state.projectPauses }
      const folder = projectFolderName({ name: project })

      if (pause) {
        projects = {
          ...projects,
          [folder]: pause,
        }
      } else {
        delete projects[folder]
      }

      return {
        ...state,
        projectPauses: projects,
      }
    }

    return {
      ...state,
      pause,
    }
  }

  if (name === 'task' && action === 'hold' && card) {
    const id = option({ flag: '--event-id' })
    const reason = option({ flag: '--reason' })

    if (!id || !reason) {
      return state
    }

    return update({
      patch: {
        pause: {
          id,
          reason,
          actor: 'web',
          at: new Date().toISOString(),
        },
      },
    })
  }

  if (name === 'task' && action === 'create') {
    const event = option({ flag: '--event-id' })
    const title = option({ flag: '--title' })?.trim()
    const key = option({ flag: '--key' }) ?? `task:${event}`
    const harness = knownHarness({ name: option({ flag: '--harness' }) })
    const parentRef = option({ flag: '--parent' })
    const parentId = parentRef ? state.keys[parentRef] ?? parentRef : undefined
    const missingParent = parentId && !state.cards[parentId]

    if (!event || !title || state.keys[key] || missingParent) {
      return state
    }

    const pending: Card = {
      id: key,
      key,
      title,
      titleSet: true,
      brief: option({ flag: '--brief' }),
      replies: harness && args.includes('--start') ? [
        {
          id: `${event}:worker`,
          state: 'queued',
          worker: { agent: { harness } },
        },
      ] : undefined,
      project: option({ flag: '--project' }),
      workspace: 'unassigned',
      tags: [],
      attention: [],
      links: [],
      sourceRefs: [],
      parentId,
      revision: 0,
      createdSeq: state.seq + 1,
      updatedSeq: 0,
      updatedAt: '',
    }

    const before = option({ flag: '--before' })

    try {
      pending.rank = newTaskRank({
        state,
        card: pending,
        before,
      })
    } catch (error) {
      if (error instanceof TitanError) {
        return state
      }

      throw error
    }

    return {
      ...state,
      cards: {
        ...state.cards,
        [key]: pending,
      },
      keys: {
        ...state.keys,
        [key]: key,
      },
    }
  }

  if (name === 'titan-agent') {
    const agent = JSON.parse(args[0] ?? '{}') as AgentConfig

    return {
      ...state,
      config: {
        ...config,
        titan: {
          ...config.titan,
          agent,
          oneOffs: [
            ...new Set([
              ...config.titan.oneOffs ?? [],
              ...agent.account ? [agent.account] : [],
            ]),
          ],
        },
      },
    }
  }

  if (name === 'view' && action === 'set') {
    return {
      ...state,
      view: savedView({
        state,
        input: JSON.parse(option({ flag: '--json' }) ?? '{}'),
      }),
    }
  }

  if (name === 'task' && card) {
    if (action === 'arrange') {
      const ranks = firstArrangement({
        state,
        card,
        before: option({ flag: '--before' }),
      })

      if (ranks) {
        return {
          ...state,
          cards: {
            ...state.cards,
            ...Object.fromEntries(Object.entries(ranks).map(([
              id,
              rank,
            ]) => [
              id,
              {
                ...state.cards[id]!,
                rank,
                arranged: true,
              },
            ])),
          },
        }
      }

      return update({
        patch: {
          rank: taskRank({
            state,
            card,
            before: option({ flag: '--before' }),
          }),
          arranged: true,
        },
      })
    }

    if (action === 'parent') {
      const parentRef = args[2]

      if (parentRef === 'none') {
        const detached = {
          ...card,
          parentId: undefined,
        }
        const before = option({ flag: '--before' })
        const placed = before !== undefined || joinsHandOrder({
          state,
          card: detached,
        })

        return update({
          patch: {
            parentId: undefined,
            rank: placed ? taskRank({
              state,
              card: detached,
              before,
            }) : card.rank,
            arranged: placed ? true : undefined,
          },
        })
      }

      const parent = state.cards[parentRef ?? ''] ?? state.cards[state.keys[parentRef ?? ''] ?? '']
      const hasChildren = Object.values(state.cards).some(child => child.parentId === card.id)

      if (!parent || parent.id === card.id || parent.parentId || hasChildren) {
        return state
      }

      return update({ patch: { parentId: parent.id } })
    }

    if (action === 'rename') {
      const title = option({ flag: '--title' }), project = option({ flag: '--project' })

      return update({
        patch: {
          ...(title !== undefined ? {
            title,
            titleSet: true,
          } : {}),
          ...(project !== undefined ? { project: project || undefined } : {}),
        },
      })
    }

    if (action === 'project') {
      return update({ patch: { project: option({ flag: '--project' }) } })
    }

    if (action === 'hide') {
      return update({ patch: { hidden: true } })
    }

    if (action === 'brief') {
      return update({ patch: { brief: option({ flag: '--brief' }) ?? '' } })
    }

    if (action === 'remind') {
      let reminder: TaskReminder | undefined

      if (args[2] !== 'clear') {
        const when = args[2] ?? ''
        reminder = {
          id: option({ flag: '--event-id' }) ?? 'pending',
          // The request boundary normalizes time once; pending edits may outlive it.
          at: when,
        }
        const repeat = reminderRepeat({
          when,
          every: option({ flag: '--every' }),
          until: option({ flag: '--until' }),
        })

        if (repeat) {
          reminder.repeat = repeat
        }
      }

      return update({ patch: { reminder } })
    }
  }

  if (name === 'titan' && action === 'set') {
    const title = option({ flag: '--name' })
    const identity = option({ flag: '--identity' })

    return {
      ...state,
      config: {
        ...config,
        ...(title ? { name: title } : {}),
        titan: {
          ...config.titan,
          ...(identity ? { id: identity } : {}),
        },
      },
    }
  }

  return state
}

export function currentRevision({
  state,
  edit,
}: {
  state: TitanState
  edit: Edit
}): string[] {
  const args = [...edit.args], index = args.indexOf('--if-revision')

  if (index >= 0) {
    const ref = args[1] ?? ''
    const card = state.cards[ref] ?? state.cards[state.keys[ref] ?? '']
    args[index + 1] = String(edit.name === 'view' ? state.viewRevision ?? 0 : edit.name === 'titan' ? state.configRevision ?? 0 : card?.revision ?? 0)
  }

  return args
}
