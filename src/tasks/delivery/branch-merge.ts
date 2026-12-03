import { commit, type Output } from '#app/cli-support.ts'
import type { Meta } from '#app/command-meta.ts'
import { TITAN_ACTOR, ownerActor } from '#app/actors.ts'
import type { TitanState } from '#app/model.ts'
import { git } from '#projects/git.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from '#tasks/model.ts'
import { titanEvent } from '#titan/titan.ts'
import type { LandingRule } from './model.ts'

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
    ...(help ? { help } : {}),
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

  const source = state.titanMessages?.find(message => fromMessage && message.id === fromMessage)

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

// task merge <task> on a branch-landing task: fast-forwards the copy's base in the project checkout to the task branch.
export async function mergeBranch({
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
  const copy = card.copy

  if (!copy || copy.state === 'removed' || copy.via !== 'worktree' || !copy.branch || !copy.base) {
    refuse({ message: `task ${card.id} has no task branch with a known base to land` })
  }

  const project = copy.project
  const branch = copy.branch
  const into = copy.base
  const read = async ({ args }: { args: string[] }) => await git({
    cwd: project,
    args,
  })
  const current = await read({
    args: [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ],
  })

  if (current.out !== into) {
    refuse({
      message: `${project} is on ${current.out || 'a detached HEAD'}, not ${into}`,
      help: [`Switch the project checkout to ${into}, then land the branch again`],
    })
  }

  const status = await read({
    args: [
      'status',
      '--porcelain',
    ],
  })

  if (!status.ok || status.out) {
    refuse({ message: `${project} has uncommitted changes; commit or clean them before landing the branch` })
  }

  const tip = await read({
    args: [
      'rev-parse',
      '--verify',
      `refs/heads/${branch}^{commit}`,
    ],
  })
  const before = await read({
    args: [
      'rev-parse',
      'HEAD',
    ],
  })

  if (!tip.ok || !before.ok) {
    refuse({ message: `could not read ${branch} or ${into} in ${project}: ${tip.err || before.err}` })
  }

  const fastForward = await read({
    args: [
      'merge-base',
      '--is-ancestor',
      before.out,
      tip.out,
    ],
  })

  if (!fastForward.ok) {
    refuse({
      message: `${branch} has diverged from ${into}, so it cannot land as a fast-forward`,
      help: [`Have the worker rebase ${branch} onto ${into}, then land it again`],
    })
  }

  const merged = await read({
    args: [
      'merge',
      '--ff-only',
      '--quiet',
      tip.out,
    ],
  })

  if (!merged.ok) {
    refuse({
      message: `git could not fast-forward ${into} to ${branch}: ${merged.err}`,
      code: 'MERGE_FAILED',
    })
  }

  const proof = {
    into,
    before: before.out,
    commit: tip.out,
    at: meta.at,
    by: meta.actor,
  }
  const receipt = await commit({
    titanId,
    meta,
    intent: {
      type: 'task.copy',
      card: card.id,
    },
    decide: ({ state }) => {
      const now = state.cards[card.id]?.copy

      if (!now || now.path !== copy.path || now.branch !== branch) {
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
