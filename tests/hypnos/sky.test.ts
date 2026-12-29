// Runs for: apps/server/hypnos, apps/web/src/hypnos
import { expect, test } from 'vitest'
import { skyTime } from '#hypnos/sky-time.ts'
import { zoneCoordinates, readSkyCoordinates } from '#hypnos/sky-zone.ts'

const NEW_YORK = '+404251-0740023'
const ZONE_TABLE = `# tzdb timezone descriptions\nUS\t${NEW_YORK}\tAmerica/New_York\tEastern (most areas)\nBR\t-2332-04637\tAmerica/Sao_Paulo\n`

test(
  'use the computer zone table coordinates, including signed seconds, without a city table',
  () => {
    const city = zoneCoordinates({
      text: ZONE_TABLE,
      timeZone: 'America/New_York',
    })!
    expect(city.latitude).toBeCloseTo(40 + 42 / 60 + 51 / 3600)
    expect(city.longitude).toBeCloseTo(-(74 + 23 / 3600))
    expect(zoneCoordinates({
      text: ZONE_TABLE,
      timeZone: 'America/Sao_Paulo',
    })).toEqual({
      latitude: -(23 + 32 / 60),
      longitude: -(46 + 37 / 60),
    })
    expect(zoneCoordinates({
      text: ZONE_TABLE,
      timeZone: 'America/Unknown',
    })).toBeUndefined()
    expect(zoneCoordinates({
      text: 'XX\t+9160-18100\tUnknown',
      timeZone: 'Unknown',
    })).toBeUndefined()
  },
)

test(
  'solar daylight follows the zone city and season, and the sun moves within it',
  () => {
    const coordinates = zoneCoordinates({
      text: ZONE_TABLE,
      timeZone: 'America/New_York',
    })!
    const morning = skyTime({
      at: Date.parse('2026-06-21T13:00:00Z'),
      timeZone: 'America/New_York',
      coordinates,
    })
    const afternoon = skyTime({
      at: Date.parse('2026-06-21T20:00:00Z'),
      timeZone: 'America/New_York',
      coordinates,
    })
    expect(morning.phase).toBe('day')
    expect(afternoon.progress).toBeGreaterThan(morning.progress)
    expect(morning.sunrise).toBeGreaterThan(Date.parse('2026-06-21T09:15:00Z'))
    expect(morning.sunrise).toBeLessThan(Date.parse('2026-06-21T09:35:00Z'))
    expect(morning.sunset).toBeGreaterThan(Date.parse('2026-06-22T00:20:00Z'))
    expect(morning.sunset).toBeLessThan(Date.parse('2026-06-22T00:40:00Z'))
    const winter = skyTime({
      at: Date.parse('2026-12-21T17:00:00Z'),
      timeZone: 'America/New_York',
      coordinates,
    })
    expect(winter.sunset! - winter.sunrise!).toBeLessThan(morning.sunset! - morning.sunrise!)
    expect(skyTime({
      at: morning.sunrise!,
      timeZone: 'America/New_York',
      coordinates,
    }).phase).toBe('sunrise')
    expect(skyTime({
      at: morning.sunset!,
      timeZone: 'America/New_York',
      coordinates,
    }).phase).toBe('sunset')
  },
)

test(
  'sun progress has no jump between the sunrise or sunset phase and the day',
  () => {
    const coordinates = zoneCoordinates({
      text: ZONE_TABLE,
      timeZone: 'America/New_York',
    })!
    const {
      sunrise,
      sunset,
    } = skyTime({
      at: Date.parse('2026-06-21T13:00:00Z'),
      timeZone: 'America/New_York',
      coordinates,
    })
    const minute = 60_000
    const skyAt = ({ time }: { time: number }) => skyTime({
      at: time,
      timeZone: 'America/New_York',
      coordinates,
    })
    const insideSunrise = skyAt({ time: sunrise! + 29 * minute })
    const afterSunrise = skyAt({ time: sunrise! + 31 * minute })
    const insideSunset = skyAt({ time: sunset! - 29 * minute })
    const beforeSunset = skyAt({ time: sunset! - 31 * minute })
    expect([
      insideSunrise.phase,
      afterSunrise.phase,
    ]).toEqual([
      'sunrise',
      'day',
    ])
    expect([
      insideSunset.phase,
      beforeSunset.phase,
    ]).toEqual([
      'sunset',
      'day',
    ])
    expect(afterSunrise.progress).toBeGreaterThan(insideSunrise.progress)
    expect(insideSunset.progress).toBeGreaterThan(beforeSunset.progress)
    expect(Math.abs(afterSunrise.progress - insideSunrise.progress)).toBeLessThan(0.01)
    expect(Math.abs(insideSunset.progress - beforeSunset.progress)).toBeLessThan(0.01)
  },
)

test(
  'missing zone data uses local fixed times across daylight saving instead of a UTC timer',
  () => {
    expect(readSkyCoordinates({
      timeZone: 'America/New_York',
      file: '/not-a-real-zone-folder/zone.tab',
    })).toBeUndefined()
    const before = skyTime({
      at: Date.parse('2026-03-07T12:00:00Z'),
      timeZone: 'America/New_York',
    })
    const after = skyTime({
      at: Date.parse('2026-03-08T12:00:00Z'),
      timeZone: 'America/New_York',
    })
    expect(before.source).toBe('fixed')
    expect(before.sunrise).toBe(Date.parse('2026-03-07T11:00:00Z'))
    expect(after.sunrise).toBe(Date.parse('2026-03-08T10:00:00Z'))
    const night = skyTime({
      at: Date.parse('2026-03-08T08:00:00Z'),
      timeZone: 'America/New_York',
    })
    expect(night.body).toBe('moon')
    expect(night.progress).toBeGreaterThan(0)
    expect(night.progress).toBeLessThan(1)
  },
)

test(
  'a sunset after local midnight keeps the sun up across the date change',
  () => {
    const coordinates = zoneCoordinates({
      text: 'US\t+643004-1652423\tAmerica/Nome\n',
      timeZone: 'America/Nome',
    })!
    const minute = 60_000
    const midnight = Date.parse('2026-06-21T08:00:00Z')
    const skyAt = ({ time }: { time: number }) => skyTime({
      at: time,
      timeZone: 'America/Nome',
      coordinates,
    })
    const before = skyAt({ time: midnight - 2 * minute })
    const after = skyAt({ time: midnight + minute })

    expect(before.body).toBe('sun')
    expect(after.body).toBe('sun')
    expect(after.phase).toBe('day')
    expect(after.sunset).toBe(before.sunset)
    expect(after.sunset!).toBeGreaterThan(midnight)
    expect(Math.abs(after.progress - before.progress)).toBeLessThan(0.01)
    expect(skyAt({ time: after.sunset! }).phase).toBe('sunset')
    expect(skyAt({ time: after.sunset! + 31 * minute }).body).toBe('moon')
  },
)

test(
  'a zone across the date line from its longitude keeps its own night and noon',
  () => {
    const coordinates = zoneCoordinates({
      text: 'TO\t-210800-1751200\tPacific/Tongatapu\n',
      timeZone: 'Pacific/Tongatapu',
    })!
    const night = skyTime({
      at: Date.parse('2026-06-20T13:00:00Z'),
      timeZone: 'Pacific/Tongatapu',
      coordinates,
    })
    const noon = skyTime({
      at: Date.parse('2026-06-20T23:00:00Z'),
      timeZone: 'Pacific/Tongatapu',
      coordinates,
    })

    expect(night.phase).toBe('night')
    expect(night.body).toBe('moon')
    expect(night.sunrise).toBeGreaterThan(Date.parse('2026-06-20T18:00:00Z'))
    expect(night.sunrise).toBeLessThan(Date.parse('2026-06-20T18:40:00Z'))
    expect(noon.phase).toBe('day')
    expect(noon.body).toBe('sun')
    expect(noon.progress).toBeGreaterThan(0.4)
    expect(noon.progress).toBeLessThan(0.6)
  },
)

test(
  'polar daylight and darkness remain finite, without inventing a sunrise',
  () => {
    const coordinates = {
      latitude: 78.22,
      longitude: 15.65,
    }
    const summer = skyTime({
      at: Date.parse('2026-06-21T12:00:00Z'),
      timeZone: 'Arctic/Longyearbyen',
      coordinates,
    })
    const winter = skyTime({
      at: Date.parse('2026-12-21T12:00:00Z'),
      timeZone: 'Arctic/Longyearbyen',
      coordinates,
    })
    expect(summer.body).toBe('sun')
    expect(winter.body).toBe('moon')
    expect(summer.sunrise).toBeUndefined()
    expect(winter.sunset).toBeUndefined()
    expect(Number.isFinite(summer.progress)).toBe(true)
    expect(Number.isFinite(winter.progress)).toBe(true)
  },
)
