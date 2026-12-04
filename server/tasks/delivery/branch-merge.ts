import { commit, type Output } from '#core/cli-support.ts'
import type { Meta } from '#core/command-meta.ts'
import { readChanges } from '#core/event-log.ts'
import { TITAN_ACTOR, ownerActor } from '#core/actors.ts'
import type { TitanState } from '#core/model.ts'
import { loadTitan } from '#core/store.ts'
import { git } from '#projects/git.ts'
import type { TaskCopy } from '#projects/model.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from '#tasks/model.ts'
import { titanEvent } from '#titan/titan.ts'
import type { LandingRule } from './model.ts'
import { taskLanding } from './rule.ts'

const pendingLandings = new Map<string, Promise<Output>>()

function refuse({
  message,
  code = 'CONFLICT',
  help,
}: {
  message: string
  code?: string
  help?: string[]
}): never {
  throw new TitanError({
    message,
    code,
    help,
  })
}

function requireLander({
  state,
  card,
  rule,
  meta,
  fromMessage,
}: {
  state: TitanState
  card: Card
  rule: LandingRule
  meta: Meta
  fromMessage?: string
}): void {
  if (ownerActor({ actor: meta.actor })) {
    return
  }

  if (meta.actor !== TITAN_ACTOR) {
    refuse({
      message: 'only the owner or Titan lands a task branch; report the work in worker.log instead',
      code: 'FORBIDDEN',
    })
  }

  if (rule.merge === 'titan') {
    return
  }

  const source = state.titanMessages?.find(message => message.id === fromMessage)

  if (fromMessage && !source) {
    refuse({
      message: 'Owner message not found',
      code: 'NOT_FOUND',
    })
  }

  if (source?.action !== 'send' || !ownerActor({ actor: source.actor })) {
    refuse({
      message: `the owner lands the branch of task ${card.id}`,
      code: 'FORBIDDEN',
      help: ['Pass --from-message <id> with the owner\'s message that asks for it'],
    })
  }
}

function sameWorktree({
  current,
  copy,
}: {
  current?: TaskCopy
  copy: TaskCopy
}): TaskCopy | undefined {
  const same = current && current.state !== 'removed' && current.path === copy.path
    && current.branch === copy.branch && current.base === copy.base
    && current.project === copy.project
    && current.via === copy.via

  return same ? current : undefined
}

export async function mergeBranch({
  titanId,
  card,
  meta,
  fromMessage,
}: {
  titanId: string
  card: Card
  meta: Meta
  fromMessage?: string
}): Promise<Output> {
  const project = card.copy?.project ?? card.project ?? card.id
  const pending = pendingLandings.get(project)
  const landing = (async () => {
    if (pending) {
      await Promise.allSettled([pending])
    }

    const state = loadTitan({ titanId }).state
    const current = state.cards[card.id]

    if (!current || (current.copy?.project ?? current.project ?? current.id) !== project) {
      refuse({ message: `task ${card.id} changed while waiting to land the branch` })
    }

    const rule = taskLanding({
      state,
      card: current,
    })

    if (rule?.landing !== 'branch') {
      refuse({ message: `task ${card.id} no longer lands as a branch` })
    }

    return await landBranch({
      titanId,
      state,
      card: current,
      rule,
      meta,
      fromMessage,
    })
  })()

  pendingLandings.set(
    project,
    landing,
  )

  try {
    return await landing
  } finally {
    if (pendingLandings.get(project) === landing) {
      pendingLandings.delete(project)
    }
  }
}

async function landBranch({
  titanId,
  state,
  card,
  rule,
  meta,
  fromMessage,
}: {
  titanId: string
  state: TitanState
  card: Card
  rule: LandingRule
  meta: Meta
  fromMessage?: string
}): Promise<Output> {
  requireLander({
    state,
    card,
    rule,
    meta,
    fromMessage,
  })
  const intent = {
    type: 'task.copy' as const,
    card: card.id,
  }

  if (meta.id !== undefined && Object.hasOwn(
    state.eventIds,
    meta.id,
  )) {
    const original = readChanges({
      titanId,
      ids: [meta.id],
    })[0]

    if (!original) {
      refuse({
        message: `landing receipt expired: ${meta.id}`,
        code: 'RECEIPT_EXPIRED',
      })
    }

    const proof = original.type === 'task.copy' ? original.data.after.merged : undefined

    if (original.type !== 'task.copy' || original.cardId !== card.id || !proof
      || original.data.before?.merged?.at === proof.at) {
      refuse({
        message: `event id ${meta.id} was already used`,
        code: 'IDEMPOTENCY_CONFLICT',
      })
    }

    const receipt = await commit({
      titanId,
      meta,
      intent,
      decide: () => refuse({ message: 'the original landing receipt is no longer available' }),
    })

    return {
      ...receipt,
      merge: 'merged',
      branch: original.data.after.branch,
      into: proof.into,
      before: proof.before,
      commit: proof.commit,
    }
  }

  const copy = card.copy

  if (!copy || copy.state === 'removed' || copy.via !== 'worktree' || !copy.branch || !copy.base) {
    refuse({ message: `task ${card.id} has no task branch with a known base to land` })
  }

  const project = copy.project
  const branch = copy.branch
  const into = copy.base

  if (meta.ifRevision !== undefined && meta.ifRevision !== card.revision) {
    refuse({
      message: `task ${card.id} is at revision ${card.revision}, expected ${meta.ifRevision}`,
      code: 'CONFLICT',
    })
  }

  const baseRef = `refs/heads/${into}`
  const inProject = ({ args }: { args: string[] }) => git({
    cwd: project,
    args,
  })
  const status = await inProject({
    args: [
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
  })

  if (!status.ok) {
    refuse({ message: `could not check the project checkout in ${project}: ${status.err}` })
  }

  if (status.out) {
    refuse({ message: `${project} has uncommitted changes; commit or clean them before landing the branch` })
  }

  const tip = await inProject({
    args: [
      'rev-parse',
      '--verify',
      `refs/heads/${branch}^{commit}`,
    ],
  })
  const before = await inProject({
    args: [
      'rev-parse',
      '--verify',
      'HEAD^{commit}',
    ],
  })

  if (!tip.ok || !tip.out || !before.ok || !before.out) {
    refuse({ message: `could not read ${branch} or ${into} in ${project}: ${tip.err || before.err}` })
  }

  const fastForward = await inProject({
    args: [
      'merge-base',
      '--is-ancestor',
      before.out,
      tip.out,
    ],
  })

  const current = await inProject({
    args: [
      'symbolic-ref',
      '--quiet',
      'HEAD',
    ],
  })

  if (!current.ok || current.out !== baseRef) {
    refuse({
      message: `${project} must be checked out on ${into} before landing the branch`,
      help: [`Switch the project checkout to ${into}, then land the branch again`],
    })
  }

  if (!fastForward.ok) {
    refuse({
      message: `${branch} has diverged from ${into}, so it cannot land as a fast-forward`,
      help: [`Have the worker rebase ${branch} onto ${into}, then land it again`],
    })
  }

  const latest = loadTitan({ titanId }).state
  const latestCard = latest.cards[card.id]

  if (!latestCard || !sameWorktree({
    current: latestCard.copy,
    copy,
  })
    || (meta.ifRevision !== undefined && latestCard.revision !== meta.ifRevision)) {
    refuse({ message: `task ${card.id} changed while preparing to land the branch` })
  }

  const latestRule = taskLanding({
    state: latest,
    card: latestCard,
  })

  if (latestRule?.landing !== 'branch') {
    refuse({ message: `task ${card.id} no longer lands as a branch` })
  }

  requireLander({
    state: latest,
    card: latestCard,
    rule: latestRule,
    meta,
    fromMessage,
  })

  if (meta.id !== undefined && Object.hasOwn(
    latest.eventIds,
    meta.id,
  )) {
    return await landBranch({
      titanId,
      state: latest,
      card: latestCard,
      rule: latestRule,
      meta,
      fromMessage,
    })
  }

  const merged = await inProject({
    args: [
      'merge',
      '--ff-only',
      '--quiet',
      '--no-autostash',
      '--no-squash',
      '--no-overwrite-ignore',
      tip.out,
    ],
  })

  if (!merged.ok) {
    refuse({
      message: `git could not fast-forward ${into} to ${branch}: ${merged.err}`,
      code: 'MERGE_FAILED',
    })
  }

  const landed = await inProject({
    args: [
      'rev-parse',
      '--verify',
      baseRef,
    ],
  })

  if (!landed.ok || landed.out !== tip.out) {
    refuse({
      message: `could not confirm that ${into} reached ${tip.out} in ${project}`,
      code: 'MERGE_FAILED',
    })
  }

  const previousLanding = before.out === tip.out && copy.merged?.into === into
    && copy.merged.commit === tip.out ? copy.merged : undefined
  const proof = {
    into,
    before: previousLanding?.before ?? before.out,
    commit: tip.out,
    at: meta.at,
    by: meta.actor,
  }
  const receipt = await commit({
    titanId,
    meta: {
      ...meta,
      ifRevision: undefined,
    },
    intent,
    decide: ({
      state,
      meta,
    }) => {
      const now = sameWorktree({
        current: state.cards[card.id]?.copy,
        copy,
      })

      if (!now) {
        refuse({ message: `the task copy changed before landing could be recorded for ${card.id}` })
      }

      const alreadyLanded = now.merged?.into === into
        && now.merged.commit === tip.out && before.out === tip.out

      if (meta.id === undefined && alreadyLanded) {
        return { skipped: 'unchanged' }
      }

      return titanEvent({
        state,
        meta,
        cardId: card.id,
        change: {
          type: 'task.copy',
          data: {
            before: now,
            after: {
              ...now,
              merged: proof,
            },
          },
        },
      })
    },
  })

  return {
    ...receipt,
    merge: 'merged',
    branch,
    into,
    before: proof.before,
    commit: proof.commit,
  }
}
