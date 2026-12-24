import type { Output } from '#core/cli-support.ts'
import type { Meta } from '#core/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { TitanError } from '#store/errors.ts'
import { loadTitan } from '#core/store.ts'
import { checkCopy } from './copy-check.ts'
import { settleCopy } from './copy-settle.ts'

export async function copyCommand({
  titanId,
  ref,
  action,
  values,
  meta,
}: {
  titanId: string
  ref: string
  action?: string
  values: Record<string, string | boolean | undefined>
  meta: Meta
}): Promise<Output> {
  const card = findCard({
    state: loadTitan({ titanId }).state,
    ref,
  })

  if (action === undefined) {
    if (!card.copy) {
      return {
        task: card.id,
        copy: 'none: this task has no copy of its own',
      }
    }

    return {
      task: card.id,
      copy: card.copy,
      ...(card.copy.state !== 'removed' ? {
        check: await checkCopy({
          card,
          copy: card.copy,
        }),
      } : {}),
    }
  }

  if (action !== 'remove' || (values.safe && values.discard)) {
    throw new TitanError({
      message: 'Use task copy <task> [remove [--safe | --discard]]',
      code: 'VALIDATION_ERROR',
    })
  }

  const {
    copy,
    check,
  } = await settleCopy({
    titanId,
    ref: card.id,
    mode: values.discard ? 'discard' : values.safe ? 'safe' : 'check',
    meta,
  })

  const help = ['Land its current work and run task copy remove again.']

  if (copy?.via === 'worktree') {
    help.push('Only the owner can run task copy remove --discard to save its work under refs/othrys/discarded/ and remove the copy.')
  }

  return {
    task: card.id,
    copy: copy ?? 'none: this task has no copy of its own',
    ...(check ? { check } : {}),
    ...(copy?.state === 'flagged' ? { help } : {}),
  }
}
