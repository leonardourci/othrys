import { requireHandoffAvailable } from '#workers/handoff-checkout.ts'
import { randomUUID } from 'node:crypto'
import { taskLease } from '#routine-helper/leases.ts'
import { COPY_LEASE_PREFIX, requireCopyAvailable } from './copy-lease.ts'
import { searchLinksOnce, type LinksTo } from '#tasks/leftovers.ts'
import { forgetRemovedPackages, removalEnded } from '#tasks/idle-copy.ts'
import { quietRunner } from '#tasks/run-quietly.ts'
import { pendingSteering } from '#messages/steering.ts'
import { notifySteering } from '#messages/inbox-delivery.ts'
import { background } from '#app/background.ts'
import { askHost } from '#app/server-state.ts'
import type { Meta } from '#cli/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { titanConfig } from '#titan/config.ts'
import { titanEvent } from '#titan/titan.ts'
import { TitanError } from '#store/errors.ts'
import type { TaskCopy } from './model.ts'
import { drainSpool } from '#hooks/ingest.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { canonical } from '#store/paths.ts'
import { applyDecision } from '#store/decision.ts'
import { checkCopy, removeCopy, type CheckAside, type CopyCheck } from './copy-check.ts'
import { pushFolder } from './copy-create.ts'
import { anotherTaskUsesCopy, RELEASED_COPY_KEPT, staysInPool } from './copy-pool.ts'
import { emptyForPool, filesFromCopyText, linksToCopy, takeOutFiles, tooBigForGit } from './copy-files.ts'
import { checkSavedWork, lastSavedWork, saveDiscardedWork, savedWorkText, type SavedWork } from './copy-discard.ts'
import { ownerActor } from '#titan/actors.ts'

const quiet = ({ meta }: { meta: Meta }): Meta => ({
  ...meta,
  id: undefined,
  ifRevision: undefined,
})

function releaseReason({
  copy,
  pooled,
  why,
}: {
  copy: TaskCopy
  pooled: boolean
  why: string
}): string {
  if (copy.via === 'command') {
    return `${why}; the folder stays for the project's copy tool`
  }

  return pooled ? `${why}; its folder went back to the pool` : why
}

export type Settle = 'check' | 'safe' | 'discard' | 'save'

export async function settleCopy({
  titanId,
  ref,
  mode = 'check',
  meta,
  checkAside,
  linksTo = searchLinksOnce({ runQuietly: quietRunner() }),
}: {
  titanId: string
  ref: string
  mode?: Settle
  meta: Meta
  checkAside?: CheckAside
  linksTo?: LinksTo
}): Promise<{
  copy: TaskCopy | null
  check?: CopyCheck
  stays?: string
}> {
  const state = loadTitan({ titanId }).state
  const card = findCard({
    state,
    ref,
  })
  const copy = card.copy
  const savesWork = mode === 'discard' || mode === 'save'

  if (mode === 'discard' && !ownerActor({ actor: meta.actor })) {
    throw new TitanError({
      message: `only the owner discards the copy of ${card.id}`,
      code: 'FORBIDDEN',
      help: ['Ask the owner; the task card offers Discard work on a kept copy'],
    })
  }

  if (!copy || copy.state === 'removed') {
    return { copy: copy ?? null }
  }

  await removalEnded({ copy: canonical({ path: copy.path }) ?? copy.path })
  requireHandoffAvailable({
    titanId,
    task: card.id,
  })

  requireCopyAvailable({
    titanId,
    task: card.id,
  })
  const leaseActor = `${COPY_LEASE_PREFIX}${randomUUID()}`
  const releaseLease = taskLease({
    titanId,
    task: card.id,
    actor: leaseActor,
  })

  try {
    let check = await checkCopy({
      card,
      copy,
    })

    const requireSafe = () => {
      if (mode === 'discard' && copy.via === 'command' && (!check.clean || !check.landed)) {
        throw new TitanError({
          message: `The copy of ${card.id} contains unlanded work`,
          code: 'CONFLICT',
          help: ['Land its current work before removing the copy'],
        })
      }

      if (mode === 'safe' && copy.via === 'worktree' && (!check.clean || !check.landed)) {
        throw new TitanError({
          message: `the copy of ${card.id} has uncommitted changes or unproved work, so it is not safe to remove`,
          code: 'CONFLICT',
          help: ['Land the current work first'],
        })
      }
    }

    requireSafe()

    if (check.gone || savesWork || mode === 'safe' || !('reason' in check)) {
      const released = await askHost({
        titanId,
        body: {
          action: 'release',
          task: card.id,
          permanent: true,
          actor: meta.actor,
        },
      })

      if (released.busy) {
        throw new TitanError({
          message: `Cannot release a copy while its worker is ${String(released.busy)}`,
          code: 'CONFLICT',
        })
      }

      check = await checkCopy({
        card,
        copy,
      })
      requireSafe()
    }

    let after: TaskCopy
    let pooled = false

    const whereKept = ({ ref }: { ref?: string }): string => {
      const ownFiles = filesFromCopyText({
        task: card.id,
        project: copy.project,
      })
      const places: string[] = []

      if (ref) {
        places.push(savedWorkText({
          ref,
          task: card.id,
          project: copy.project,
        }))
      }

      if (ownFiles) {
        places.push(ownFiles)
      }

      return places.map(place => `; ${place}`).join('')
    }

    if (check.gone) {
      const ref = await lastSavedWork({
        project: copy.project,
        task: card.id,
      })
      after = {
        ...copy,
        state: 'removed',
        reason: `its folder was already gone${whereKept({ ref })}`,
      }
    } else if (savesWork || mode === 'safe' || !('reason' in check)) {
      pooled = !savesWork && copy.via === 'worktree' && await staysInPool({
        titanId,
        state,
        copy,
      })
      let failed: string | undefined
      let saved: SavedWork | undefined

      if (copy.via === 'worktree' && anotherTaskUsesCopy({
        titanId,
        task: card.id,
        path: copy.path,
      })) {
        pooled = false
        failed = 'another task uses it'
      } else if (copy.via === 'worktree' && !pooled) {
        if (savesWork) {
          saved = await saveDiscardedWork({
            task: card.id,
            copy,
            at: meta.at,
            landedHead: 'reason' in check ? undefined : check.head,
            leftOut: await tooBigForGit({ path: copy.path }),
          })
        }

        const links = await linksToCopy({
          copy,
          linksTo,
        })
        failed = await removeCopy({
          copy,
          force: saved?.ref !== undefined,
          checkedHead: saved?.head ?? ('reason' in check ? undefined : check.head),
          checkedWorktrees: 'reason' in check ? [] : check.checkedWorktrees,
          checkAside: async ({ path }) => {
            const reason = await checkAside?.({ path })

            return reason || !saved ? reason : checkSavedWork({
              path,
              task: card.id,
              project: copy.project,
              saved,
            })
          },
          takeOut: ({
            path,
            inside,
          }) => takeOutFiles({
            path,
            inside,
            copy,
            task: card.id,
            links,
            builds: mode === 'save',
            tooBig: saved?.leftOut ?? [],
          }),
          stillAvailable: () => !anotherTaskUsesCopy({
            titanId,
            task: card.id,
            path: copy.path,
          }),
        })
      }

      if (pooled) {
        forgetRemovedPackages({ copy: copy.path })
        await emptyForPool({
          copy,
          task: card.id,
          links: await linksToCopy({
            copy,
            linksTo,
          }),
        })
      }

      const savedRef = saved?.ref
      const keptAt = whereKept({
        ref: savedRef ?? await lastSavedWork({
          project: copy.project,
          task: card.id,
        }),
      })
      let why = 'its work landed'

      if (savedRef) {
        why = mode === 'save' ? 'cleared up after the task was closed' : 'discarded'
      } else if (mode === 'safe') {
        why = 'confirmed safe'
      } else if (savesWork) {
        why = 'removed after its work landed'
      }

      if (failed && mode === 'save') {
        return {
          copy,
          check,
          stays: failed,
        }
      }

      after = failed
        ? {
          ...copy,
          state: 'flagged',
          reason: `${failed}${keptAt}`,
        }
        : {
          ...copy,
          state: 'removed',
          reason: releaseReason({
            copy,
            pooled,
            why: `${why}${keptAt}`,
          }),
        }
    } else {
      after = {
        ...copy,
        state: 'flagged',
        reason: check.reason,
      }
    }

    if (after.state === 'flagged' && copy.reason?.startsWith(RELEASED_COPY_KEPT)) {
      after.reason = `${RELEASED_COPY_KEPT}${after.reason}`
    }

    return await withWriter({
      titanId,
      fn: ({ writer }) => {
        drainSpool({ writer })
        const now = findCard({
          state: writer.state,
          ref: card.id,
        })

        if (now.copy?.path !== copy.path || now.copy.state === 'removed'
          || (now.copy.state === after.state && now.copy.reason === after.reason)) {
          return {
            copy: now.copy ?? null,
            check,
          }
        }

        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            meta: {
              ...meta,
              ifRevision: undefined,
            },
            cardId: now.id,
            change: {
              type: 'task.copy',
              data: {
                before: now.copy,
                after,
              },
            },
          }),
        })

        if (after.state === 'removed' && copy.via === 'worktree' && now.folder === copy.path) {
          pushFolder({
            writer,
            card: now,
            folder: null,
            meta: quiet({ meta }),
          })
        }

        if (after.state === 'flagged') {
          const text = `The copy of ${now.id} is kept: ${after.reason}. Discard it on the task once its work has landed.`
          applyDecision({
            writer,
            decision: titanEvent({
              state: writer.state,
              meta: quiet({ meta }),
              cardId: now.id,
              change: {
                type: 'titan.message',
                data: {
                  task: now.id,
                  action: 'send',
                  text,
                  titan: titanConfig({
                    state: writer.state,
                    id: titanId,
                  }).titan.id,
                },
              },
            }),
          })
        }

        return {
          copy: after,
          check,
        }
      },
    })
  } finally {
    releaseLease()
    background({
      name: 'copy settlement replies',
      run: async () => {
        const saved = loadTitan({ titanId }).state.cards[card.id]

        if (!saved) {
          return
        }

        for (const message of pendingSteering({ card: saved })) {
          const latest = loadTitan({ titanId }).state.cards[card.id]
          const current = latest?.steering?.find(item => item.id === message.id)

          if (!current || current.ack || !current.attempts.every(attempt => attempt.result === 'deferred')) {
            continue
          }

          await notifySteering({
            titanId,
            card: card.id,
            message: message.id,
            attempt: `${leaseActor}:${message.id}`,
          })
        }
      },
    })
  }
}
