import { useCallback, useSyncExternalStore } from 'react'

interface NightWindow {
  titanId: string
  request: string
  activate: boolean
  open: boolean
  nightId?: string
  scene: 'tonight' | 'morning'
}
let current: NightWindow | null = null
const changes = new EventTarget()
const publish = () => changes.dispatchEvent(new Event('change'))

export function openHypnos({ titanId }: { titanId: string }) {
  current = {
    titanId,
    request: crypto.randomUUID(),
    activate: true,
    scene: 'tonight',
    open: true,
  }
  publish()
}

export function showTonight({ request }: { request?: string } = {}) {
  if (current && (request === undefined || request === current.request)) {
    current = {
      ...current,
      activate: false,
      scene: 'tonight',
      open: true,
    }
  }

  publish()
}

export function openMorning({
  titanId,
  nightId,
}: {
  titanId: string
  nightId: string
}) {
  current = {
    titanId,
    nightId,
    request: crypto.randomUUID(),
    activate: false,
    open: true,
    scene: 'morning',
  }
  publish()
}

export function showMorning({
  request,
  nightId,
}: {
  request?: string
  nightId: string
}) {
  if (current && (request === undefined || request === current.request)) {
    current = {
      ...current,
      activate: false,
      open: true,
      scene: 'morning',
      nightId,
    }
    publish()
  }
}

export function closeHypnos({ request }: { request?: string } = {}) {
  if (current && (request === undefined || current.request === request)) {
    current = {
      ...current,
      open: false,
    }
  }

  publish()
}

export function useHypnosOpen() {
  const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    update => {
      changes.addEventListener(
        'change',
        update,
      )

      return () => changes.removeEventListener(
        'change',
        update,
      )
    },
    [],
  )

  return useSyncExternalStore(
    subscribe,
    () => current,
  )
}

export function hypnosIsOpen({ request }: { request: string }) {
  return current?.request === request && current.open
}
