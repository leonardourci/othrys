import { z } from 'zod'

export function nightMilestone({ id }: { id: string }) {
  const match = /^hypnos-night:([0-9a-f-]{36}):(start|end):(.+)$/.exec(id)

  if (!match || !z.uuid().safeParse(match[1]).success) {
    return null
  }

  return {
    nightId: match[1]!,
    ended: match[2] === 'end',
    titanId: match[3]!,
  }
}
