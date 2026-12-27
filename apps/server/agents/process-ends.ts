import { setTimeout as delay } from 'node:timers/promises'

const GIVE_UP_WAITING_MS = 30_000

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
      GIVE_UP_WAITING_MS,
      undefined,
      { ref: false },
    ),
  ])
}
