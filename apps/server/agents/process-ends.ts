import { setTimeout as delay } from 'node:timers/promises'

// An agent asked to stop is killed long before this.
const LONGEST_END_MS = 30_000

const ends = new Map<string, Promise<void>>()

export function rememberProcess({
  session,
  ended,
}: {
  session: string
  ended: Promise<void>
}) {
  ends.set(
    session,
    ended,
  )
  void ended.then(() => {
    if (ends.get(session) === ended) {
      ends.delete(session)
    }
  })
}

export async function earlierProcessEnded({ session }: { session: string }): Promise<void> {
  await Promise.race([
    ends.get(session),
    delay(
      LONGEST_END_MS,
      undefined,
      { ref: false },
    ),
  ])
}
