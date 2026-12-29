import type { Card } from '#tasks/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { installationScope } from '#web-shared/installation.ts'

interface Addresses {
  name: string
  addresses: string[]
}

export function useDrawingPages({
  card,
  titanId,
  command,
  connected,
  wanted,
}: {
  card: Card
  titanId: string
  command: Command
  connected: boolean
  wanted: boolean
}) {
  const drawings = card.drawings ?? []
  const versions = drawings.map(drawing => `${drawing.name}:${drawing.versions.length}`).join(',')
  const {
    value,
    error,
  } = useCachedList<Addresses[]>({
    key: installationScope({ resource: `drawings:${titanId}:${card.id}:${versions}` }),
    connected: connected && wanted && drawings.length > 0,
    open: false,
    fetch: async () => (await command({
      name: 'drawings',
      args: [
        'addresses',
        card.id,
      ],
    })).drawings as Addresses[],
  })

  return {
    error,
    loaded: value !== undefined,
    address: ({
      name,
      version,
    }: {
      name: string
      version: number
    }) =>
      value?.find(drawing => drawing.name === name)?.addresses[version - 1],
  }
}

export function useDrawingAddresses({ ...request }: Parameters<typeof useDrawingPages>[0]) {
  return useDrawingPages(request).address
}
