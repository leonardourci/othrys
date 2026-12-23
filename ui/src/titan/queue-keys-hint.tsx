import { OTHER_WAY, SEND_WAY, sendKey, useEnterWay } from './composer-queue.tsx'

export function QueueKeysHint() {
  const enter = useEnterWay()
  const hint = [
    enter,
    OTHER_WAY[enter],
  ].map(way => `${sendKey({
    way,
    enter,
  })} ${SEND_WAY[way].name.toLowerCase()}`)
    .join(' · ')

  return <span className="min-w-0 flex-1 truncate">{hint}</span>
}
