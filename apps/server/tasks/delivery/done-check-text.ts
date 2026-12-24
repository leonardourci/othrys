import type { DoneCheck } from '#tasks/model.ts'

export const DONE_CHECK_SHA_CHARS = 7

export function doneCheckText({ check }: { check: Pick<DoneCheck, 'head' | 'facts'> }): string {
  if (check.facts.length) {
    return check.facts.join('; ')
  }

  const head = check.head?.slice(
    0,
    DONE_CHECK_SHA_CHARS,
  )

  return head ? `nothing missing at ${head}` : 'git could not resolve the copy head'
}
