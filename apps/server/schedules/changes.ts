import { EventEmitter } from 'node:events'

const changes = new EventEmitter()

export function watchSchedules({
  changed,
  closing,
}: {
  changed(): void
  closing: AbortSignal
}): void {
  changes.on(
    'changed',
    changed,
  )
  closing.addEventListener(
    'abort',
    () => changes.off(
      'changed',
      changed,
    ),
    { once: true },
  )
}

export const schedulesChanged = () => changes.emit('changed')
