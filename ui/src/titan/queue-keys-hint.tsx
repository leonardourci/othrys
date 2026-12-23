import { SEND_KEYS } from './composer-queue.tsx'

// Shown while the agent works, for a keyboard only.
export function QueueKeysHint() {
  return <span>{SEND_KEYS.now} send now · {SEND_KEYS.queue} queue</span>
}
