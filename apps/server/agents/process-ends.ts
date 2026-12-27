import { setTimeout as delay } from 'node:timers/promises'

const GIVE_UP_WAITING_MS = 30_000

export function createProcessEnds() {
  const ends = new Map<string, Promise<void>>()

  return {
    remember({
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
    },
    async earlierEnded({ session }: { session: string }): Promise<void> {
      await Promise.race([
        ends.get(session),
        delay(
          GIVE_UP_WAITING_MS,
          undefined,
          { ref: false },
        ),
      ])
    },
  }
}
