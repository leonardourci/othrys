import { SEND_KEYS } from './composer-queue.tsx'

export function QueueKeysHint() {
  return <span className="min-w-0 flex-1 truncate">{SEND_KEYS.now} send now · {SEND_KEYS.queue} queue</span>
}
