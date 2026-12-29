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

  const latitude = toDegrees({
    sign: parts[1],
    degrees: parts[2],
    minutes: parts[3],
    seconds: parts[4],
  })
  const longitude = toDegrees({
    sign: parts[5],
    degrees: parts[6],
    minutes: parts[7],
    seconds: parts[8],
  })

  if (latitude === undefined || longitude === undefined) {
    return undefined
  }

  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return undefined
  }

  return {
    latitude,
    longitude,
  }
}

function toDegrees({
  sign,
  degrees,
  minutes,
  seconds,
}: {
  sign: string
  degrees: string
  minutes: string
  seconds?: string
}) {
  const wholeMinutes = Number(minutes)
  const wholeSeconds = Number(seconds ?? 0)

  if (wholeMinutes >= 60 || wholeSeconds >= 60) {
    return undefined
  }

  const magnitude = Number(degrees) + wholeMinutes / 60 + wholeSeconds / 3600

  return sign === '-' ? -magnitude : magnitude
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
