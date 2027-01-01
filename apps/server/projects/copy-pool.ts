import { setTimeout as delay } from 'node:timers/promises'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { matchesProject, sameProjectPath } from './identity.ts'
import { COPY_TIMEOUT_MS, commonDir, git, onBranch } from './git.ts'
import { checkCopy, innerWorktreesDeepestFirst, removeCopy } from './copy-check.ts'
import { linksToCopy, takeOutFiles } from './copy-files.ts'
import type { TitanProject, TaskCopy } from './model.ts'
import { projectsFor } from './read.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { doneSince } from '#tasks/delivery/model.ts'
import type { LinksTo } from '#tasks/leftovers.ts'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { othrysHome } from '#store/storage.ts'
import { canonical, within } from '#store/paths.ts'
import { TitanError } from '#store/errors.ts'
import { repoProjects } from '#projects/model.ts'
import { isFolder } from '#store/folders.ts'

const claims = new Map<string, {
  titanId: string
  task?: string
  released: PromiseWithResolvers<boolean>
}>()
const POOL_IDLE = 2
export const RELEASED_COPY_KEPT = 'Released copy kept: '

export const liveCopy = ({ card }: { card: Card }) => (card.copy?.state === 'removed' ? undefined : card.copy)

// An unnamed Titan names its task branches after its id.
export const branchTitanName = ({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}) => state.config?.name || titanId

export function recordedBranches({
  titanId,
  state,
  project,
}: {
  titanId: string
  state: TitanState
  project: string
}): string[] {
  const branches = new Set<string>()

  for (const id of titanIds()) {
    const current = id === titanId ? state : loadTitan({ titanId: id }).state

    for (const { copy } of Object.values(current.cards)) {
      if (copy?.branch && sameProjectPath({
        left: copy.project,
        right: project,
      })) {
        branches.add(copy.branch)
      }
    }
  }

  return [...branches]
}

export function copiesDir(): string {
  const home = resolve(othrysHome())

  return join(
    canonical({ path: home }) ?? home,
    'copies',
  )
}

export function requireUnlinkedCopyFolder({ path }: { path: string }): void {
  if (lstatSync(
    path,
    { throwIfNoEntry: false },
  )?.isSymbolicLink()) {
    throw new TitanError({
      message: `Copies folder is a symbolic link: ${path}`,
      code: 'CONFLICT',
    })
  }
}

export function slots({
  project,
}: {
  project: TitanProject
}): string[] {
  const dir = copiesDir()
  const prefix = `${project.name}-`

  requireUnlinkedCopyFolder({ path: dir })

  if (!isFolder({ path: dir })) {
    return []
  }

  return readdirSync(
    dir,
    { withFileTypes: true },
  )
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix) && /^\d+$/.test(entry.name.slice(prefix.length)))
    .map(entry => join(
      dir,
      entry.name,
    ))
}

export const copyReleased = ({ copy }: { copy: TaskCopy }): boolean =>
  copy.state === 'removed' || copy.reason?.startsWith(RELEASED_COPY_KEPT) === true

export function ranInReleasedCopy({ card }: { card: Card }): boolean {
  const copy = card.copy

  if (!copy || !copyReleased({ copy })) {
    return false
  }

  const root = canonical({ path: copy.path })
  const path = canonical({ path: card.agent?.cwd })

  return root !== undefined && path !== undefined && (root === path || within({
    root,
    path,
  }))
}

const runsIn = ({
  state,
  path,
  except,
}: {
  state: TitanState
  path: string
  except?: string
}) =>
  Object.values(state.cards).some(card => {
    if (card.id === except || !card.sessionIds?.length || ranInReleasedCopy({ card })) {
      return false
    }

    const cwd = canonical({ path: card.agent?.cwd })

    return cwd !== undefined && (cwd === path || within({
      root: path,
      path: cwd,
    }))
  })

const holds = ({
  state,
  path,
  except,
}: {
  state: TitanState
  path: string
  except?: string
}) =>
  Object.values(state.cards).some(card => {
    if (card.id === except) {
      return false
    }

    const folder = canonical({ path: liveCopy({ card })?.path })

    return folder !== undefined && (folder === path || within({
      root: path,
      path: folder,
    }))
  })

export function anotherTaskUsesCopy({
  titanId,
  task,
  path,
}: {
  titanId: string
  task: string
  path: string
}): boolean {
  const root = canonical({ path }) ?? path

  return titanIds().some(id => {
    const state = loadTitan({ titanId: id }).state
    const except = id === titanId ? task : undefined

    return holds({
      state,
      path: root,
      except,
    }) || runsIn({
      state,
      path: root,
      except,
    })
  })
}

const idle = ({
  titanId,
  path,
  except,
}: {
  titanId: string
  path: string
  except?: string
}) => titanIds().every(id => {
  const state = loadTitan({ titanId: id }).state

  return !runsIn({
    state,
    path,
  }) && !holds({
    state,
    path,
    except: id === titanId ? except : undefined,
  })
})

export function releasedCopyOwner({
  path,
  branch,
}: {
  path: string
  branch: string
}): {
  titanId: string
  card: Card
} | undefined {
  const released = titanIds().flatMap(titanId => Object.values(loadTitan({ titanId }).state.cards)
    .filter(card => card.copy?.state === 'removed' && canonical({ path: card.copy.path }) === path)
    .map(card => ({
      titanId,
      card,
    })))
  const sameBranch = released.find(({ card }) => card.copy?.branch === branch)

  const onlyReleaseAtPath = released.length === 1 ? released[0] : undefined

  return sameBranch ?? onlyReleaseAtPath
}

export async function reusable({
  path,
  common,
}: {
  path: string
  common: string
}): Promise<boolean> {
  const status = await git({
    cwd: path,
    args: [
      'status',
      '--porcelain',
      '--untracked-files=normal',
    ],
  })

  return status.ok && status.out === '' && await commonDir({ cwd: path }) === common && await onBranch({ cwd: path })
    && (await innerWorktreesDeepestFirst({ path }))?.length === 0
}

export const checkout = ({
  cwd,
  branch,
  start,
  exists,
}: {
  cwd: string
  branch: string
  start: string
  exists: boolean
}) =>
  exists
    ? git({
      cwd,
      args: [
        'switch',
        '--quiet',
        '--no-guess',
        branch,
      ],
    })
    : git({
      cwd,
      args: [
        'checkout',
        '--quiet',
        '--no-track',
        '-b',
        branch,
        start,
      ],
    })

async function claim({
  titanId,
  task,
  path,
  vacant = false,
}: {
  titanId: string
  task?: string
  path: string
  vacant?: boolean
}): Promise<boolean> {
  return await withWriter({
    titanId,
    fn: ({ writer }) => {
      requireUnlinkedCopyFolder({ path: copiesDir() })

      const entry = lstatSync(
        path,
        { throwIfNoEntry: false },
      )

      const available = vacant ? entry === undefined : entry?.isDirectory()

      if (!available || claims.has(path)) {
        return false
      }

      if (!idle({
        titanId,
        path,
        except: task,
      })) {
        return false
      }

      writer.afterCommit({
        run: () => {
          claims.set(
            path,
            {
              titanId,
              task,
              released: Promise.withResolvers<boolean>(),
            },
          )
        },
      })

      return true
    },
  })
}

export function unclaim({ path }: { path: string }): void {
  const held = claims.get(path)
  claims.delete(path)
  held?.released.resolve(true)
}

export const reservedCopies = ({ titanId }: { titanId: string }): string[] =>
  [...claims].filter(([
    , owner,
  ]) => owner.titanId !== titanId).map(([path]) => path)

export const reservingTaskCopy = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): boolean =>
  [...claims.values()].some(owner => owner.titanId === titanId && owner.task === task)

export async function take({
  titanId,
  card,
  path,
  waitForRelease = false,
}: {
  titanId: string
  card?: Card
  path: string
  waitForRelease?: boolean
}): Promise<boolean> {
  const deadline = Date.now() + COPY_TIMEOUT_MS

  while (Date.now() < deadline) {
    const reserved = claims.get(path)

    if (await claim({
      titanId,
      task: card?.id,
      path,
    })) {
      return true
    }

    const held = claims.get(path) ?? reserved
    const remaining = deadline - Date.now()

    if (!held || remaining <= 0) {
      return false
    }

    const startMeetsTrim = card !== undefined && held.task === undefined

    if (!waitForRelease && !startMeetsTrim) {
      return false
    }

    const timeout = new AbortController()

    try {
      const released = await Promise.race([
        held.released.promise,
        delay(
          remaining,
          false,
          {
            signal: timeout.signal,
            ref: false,
          },
        ),
      ])

      if (!released) {
        return false
      }
    } finally {
      timeout.abort()
    }
  }

  return false
}

export async function freshSlot({
  titanId,
  task,
  project,
}: {
  titanId: string
  task: string
  project: TitanProject
}): Promise<string> {
  const pool = copiesDir()

  for (let n = 1; ; n++) {
    const path = join(
      pool,
      `${project.name}-${n}`,
    )

    if (await claim({
      titanId,
      task,
      path,
      vacant: true,
    })) {
      return path
    }
  }
}

export async function staysInPool({
  titanId,
  state,
  copy,
}: {
  titanId: string
  state: TitanState
  copy: TaskCopy
}): Promise<boolean> {
  const projects = repoProjects({ projects: projectsFor({ state }) })
  const project = projects.find(p => !p.detached && matchesProject({
    project: p,
    ref: copy.project,
  }))
  const path = realpathSync(copy.path)
  const common = project && await commonDir({ cwd: project.path })
  const pooled = project ? slots({
    project,
  }) : []

  if (!common || !pooled.includes(path) || !await reusable({
    path,
    common,
  })) {
    return false
  }

  let spares = 0

  for (const slot of pooled) {
    if (slot !== path && idle({
      titanId,
      path: slot,
    }) && await reusable({
      path: slot,
      common,
    })) {
      spares++

      if (spares === POOL_IDLE) {
        return false
      }
    }
  }

  return true
}

export async function trimPool({
  titanId,
  active,
  linksTo,
}: {
  titanId: string
  active(): boolean
  linksTo: LinksTo
}): Promise<void> {
  const state = loadTitan({ titanId }).state

  const projects = repoProjects({ projects: projectsFor({ state }) })

  for (const project of projects.filter(p => !p.detached)) {
    const pooled = slots({
      project,
    })

    if (!pooled.length) {
      continue
    }

    let kept = 0
    const common = await commonDir({ cwd: project.path })

    for (const path of pooled) {
      if (!active()) {
        return
      }

      if (!await take({
        titanId,
        path,
      })) {
        continue
      }

      try {
        const branch = (await git({
          cwd: path,
          args: [
            'symbolic-ref',
            '--quiet',
            '--short',
            'HEAD',
          ],
        })).out
        const owner = releasedCopyOwner({
          path,
          branch,
        })
        const copy = owner?.card.copy

        if (!owner || !copy || copy.via !== 'worktree' || !sameProjectPath({
          left: copy.project,
          right: project.path,
        }) || !common || await commonDir({ cwd: path }) !== common) {
          continue
        }

        const check = await checkCopy({
          card: owner.card,
          copy: {
            ...copy,
            path,
          },
        })

        if ('reason' in check) {
          if (doneSince({ card: owner.card })) {
            await flagReleasedCopy({
              owner,
              reason: check.reason,
            })
          }

          continue
        }

        if (check.gone) {
          continue
        }

        if (kept < POOL_IDLE && await reusable({
          path,
          common,
        })) {
          kept++
          continue
        }

        if (!doneSince({ card: owner.card })) {
          continue
        }

        const links = await linksToCopy({
          copy,
          linksTo,
        })
        const failure = await removeCopy({
          copy: {
            ...copy,
            path,
          },
          takeOut: ({
            path: checking,
            inside,
          }) => takeOutFiles({
            path: checking,
            inside,
            copy,
            task: owner.card.id,
            links,
            builds: false,
            tooBig: [],
          }),
          force: false,
          checkedHead: check.head,
          checkedWorktrees: check.checkedWorktrees,
          stillAvailable: () => {
            const current = loadTitan({ titanId: owner.titanId }).state.cards[owner.card.id]

            return current?.copy?.state === 'removed' && current.copy.path === copy.path
              && Boolean(doneSince({ card: current })) && idle({
              titanId,
              path,
            })
          },
        })

        if (failure) {
          log({
            level: 'error',
            operation: 'trimming copy pool',
            error: new Error(failure),
            titanId,
          })
        }
      } finally {
        unclaim({ path })
      }
    }
  }
}

async function flagReleasedCopy({
  owner,
  reason,
}: {
  owner: NonNullable<ReturnType<typeof releasedCopyOwner>>
  reason: string
}): Promise<void> {
  await withWriter({
    titanId: owner.titanId,
    fn: ({ writer }) => {
      const card = writer.state.cards[owner.card.id]
      const copy = card?.copy

      if (!card || !copy || copy.state !== 'removed' || copy.path !== owner.card.copy?.path || !doneSince({ card })) {
        return
      }

      applyDecision({
        writer,
        decision: titanEvent({
          state: writer.state,
          meta: {
            actor: 'othrys',
            at: new Date().toISOString(),
          },
          cardId: card.id,
          change: {
            type: 'task.copy',
            data: {
              before: copy,
              after: {
                ...copy,
                state: 'flagged',
                reason: `${RELEASED_COPY_KEPT}${reason}`,
              },
            },
          },
        }),
      })
    },
  })
}
