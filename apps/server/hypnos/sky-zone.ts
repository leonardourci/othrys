import { readFileSync } from 'node:fs'
import type { SkyCoordinates } from './sky-time.ts'

const SYSTEM_ZONE_TABLE = '/usr/share/zoneinfo/zone.tab'
const COORDINATE_PATTERN = /^([+-])(\d{2})(\d{2})(\d{2})?([+-])(\d{3})(\d{2})(\d{2})?$/

export function zoneCoordinates({
  text,
  timeZone,
}: {
  text: string
  timeZone: string
}): SkyCoordinates | undefined {
  const line = text.split('\n').find(row => !row.startsWith('#') && row.split('\t')[2] === timeZone)
  const coordinate = line?.split('\t')[1]
  const parts = coordinate?.match(COORDINATE_PATTERN)

  if (!parts) {
    return undefined
  }

  const latitudeMinutes = Number(parts[3])
  const latitudeSeconds = Number(parts[4] ?? 0)
  const longitudeMinutes = Number(parts[7])
  const longitudeSeconds = Number(parts[8] ?? 0)
  const components = [
    latitudeMinutes,
    latitudeSeconds,
    longitudeMinutes,
    longitudeSeconds,
  ]

  if (components.some(value => value >= 60)) {
    return undefined
  }

  const latitude = (Number(parts[2]) + latitudeMinutes / 60 + latitudeSeconds / 3600) * (parts[1] === '-' ? -1 : 1)
  const longitude = (Number(parts[6]) + longitudeMinutes / 60 + longitudeSeconds / 3600) * (parts[5] === '-' ? -1 : 1)

  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return undefined
  }

  return {
    latitude,
    longitude,
  }
}

export function readSkyCoordinates({
  timeZone,
  file = SYSTEM_ZONE_TABLE,
}: {
  timeZone: string
  file?: string
}): SkyCoordinates | undefined {
  try {
    return zoneCoordinates({
      text: readFileSync(
        file,
        'utf8',
      ),
      timeZone,
    })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code

    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') {
      return undefined
    }

    throw error
  }
}
