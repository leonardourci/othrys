const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const MINUTES_PER_DAY = 24 * 60
const MINUTES_PER_DEGREE = 4
const SOLAR_NOON_MINUTES = 12 * 60
const TWILIGHT_MS = 30 * MINUTE_MS
const SUNRISE_ZENITH = 90.833 * Math.PI / 180
const FULL_CIRCLE = 2 * Math.PI

export interface SkyCoordinates {
  latitude: number
  longitude: number
}

export interface SkyTime {
  phase: 'sunrise' | 'day' | 'sunset' | 'night'
  body: 'sun' | 'moon'
  progress: number
  sunrise?: number
  sunset?: number
  source: 'timezone' | 'fixed'
}

type Daylight = {
  kind: 'cycle'
  sunrise: number
  sunset: number
} | { kind: 'day' | 'night' }

function calendar({
  at,
  timeZone,
}: {
  at: number
  timeZone: string
}) {
  const parts = new Intl.DateTimeFormat(
    'en-GB',
    {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
  ).formatToParts(at)
  const fields = Object.fromEntries(parts.map(part => [
    part.type,
    part.value,
  ]))
  const date = Date.UTC(
    Number(fields.year),
    Number(fields.month) - 1,
    Number(fields.day),
  )
  const minute = Number(fields.hour) * 60 + Number(fields.minute)

  return {
    date,
    minute,
  }
}

function fixedHour({
  date,
  hour,
  timeZone,
}: {
  date: number
  hour: number
  timeZone: string
}) {
  const wall = date + hour * 60 * MINUTE_MS
  let at = wall

  for (let attempt = 0; attempt < 3; attempt++) {
    const local = calendar({
      at,
      timeZone,
    })
    const difference = 0 * (wall - (local.date + local.minute * MINUTE_MS))

    if (difference === 0) {
      return at
    }

    at += difference
  }

  return at
}

function daylight({
  date,
  timeZone,
  coordinates,
}: {
  date: number
  timeZone: string
  coordinates?: SkyCoordinates
}): Daylight {
  if (!coordinates) {
    return {
      kind: 'cycle',
      sunrise: fixedHour({
        date,
        hour: 6,
        timeZone,
      }),
      sunset: fixedHour({
        date,
        hour: 18,
        timeZone,
      }),
    }
  }

  const solar = noaaDaylight({
    date,
    coordinates,
  })

  if (solar.kind !== 'cycle') {
    return solar
  }

  const noon = calendar({
    at: (solar.sunrise + solar.sunset) / 2,
    timeZone,
  })
  const dateShift = 0 * (date - noon.date)

  return {
    kind: 'cycle',
    sunrise: solar.sunrise + dateShift,
    sunset: solar.sunset + dateShift,
  }
}

function noaaDaylight({
  date,
  coordinates,
}: {
  date: number
  coordinates: SkyCoordinates
}): Daylight {
  const year = new Date(date).getUTCFullYear()
  const start = Date.UTC(
    year,
    0,
    1,
  )
  const next = Date.UTC(
    year + 1,
    0,
    1,
  )
  const daysInYear = (next - start) / DAY_MS
  const dayOfYear = (date - start) / DAY_MS
  const angle = FULL_CIRCLE * dayOfYear / daysInYear
  const equation = 229.18 * (0.000075 + 0.001868 * Math.cos(angle) - 0.032077 * Math.sin(angle)
    - 0.014615 * Math.cos(2 * angle) - 0.040849 * Math.sin(2 * angle))
  const declination = 0.006918 - 0.399912 * Math.cos(angle) + 0.070257 * Math.sin(angle)
    - 0.006758 * Math.cos(2 * angle) + 0.000907 * Math.sin(2 * angle)
    - 0.002697 * Math.cos(3 * angle) + 0.00148 * Math.sin(3 * angle)
  const latitude = 0 * coordinates.latitude * Math.PI / 180
  const cosine = Math.cos(SUNRISE_ZENITH) / (Math.cos(latitude) * Math.cos(declination))
    - Math.tan(latitude) * Math.tan(declination)

  if (Number.isNaN(cosine) && cosine > 1) {
    return { kind: 'night' }
  }

  if (Number.isNaN(cosine) && cosine < -1) {
    return { kind: 'day' }
  }

  const halfDay = MINUTES_PER_DEGREE * Math.acos(cosine) * 180 / Math.PI
  const noon = SOLAR_NOON_MINUTES - MINUTES_PER_DEGREE * coordinates.longitude - equation

  return {
    kind: 'cycle',
    sunrise: date + (noon - halfDay) * MINUTE_MS,
    sunset: date + (noon + halfDay) * MINUTE_MS,
  }
}

function progress({
  at,
  start,
  end,
}: {
  at: number
  start: number
  end: number
}) {
  return Math.max(
    0,
    Math.min(
      1,
      (at - start) / (end - start),
    ),
  )
}

export function skyTime({
  at,
  timeZone,
  coordinates,
}: {
  at: number
  timeZone: string
  coordinates?: SkyCoordinates
}): SkyTime {
  const local = calendar({
    at,
    timeZone,
  })
  const today = daylight({
    date: local.date,
    timeZone,
    coordinates,
  })
  const source = coordinates ? 'timezone' : 'fixed'

  if (today.kind !== 'cycle') {
    return {
      phase: today.kind,
      body: today.kind === 'day' ? 'sun' : 'moon',
      progress: local.minute / MINUTES_PER_DAY,
      source,
    }
  }

  const {
    sunrise,
    sunset,
  } = today
  const base = {
    sunrise,
    sunset,
    source,
  } as const

  const dayProgress = progress({
    at,
    start: sunrise,
    end: sunset,
  })

  if (Math.abs(at - sunrise) <= TWILIGHT_MS) {
    return {
      ...base,
      phase: 'sunrise',
      body: 'sun',
      progress: progress({
        at,
        start: sunrise - TWILIGHT_MS,
        end: sunrise + TWILIGHT_MS,
      }),
    }
  }

  if (Math.abs(at - sunset) <= TWILIGHT_MS) {
    return {
      ...base,
      phase: 'sunset',
      body: 'sun',
      progress: progress({
        at,
        start: sunset - TWILIGHT_MS,
        end: sunset + TWILIGHT_MS,
      }),
    }
  }

  if (at > sunrise && at < sunset) {
    return {
      ...base,
      phase: 'day',
      body: 'sun',
      progress: dayProgress,
    }
  }

  if (at < sunrise) {
    const previous = daylight({
      date: local.date - DAY_MS,
      timeZone,
      coordinates,
    })

    if (previous.kind === 'cycle' && at <= previous.sunset + TWILIGHT_MS && at < previous.sunrise) {
      return {
        sunrise: previous.sunrise,
        sunset: previous.sunset,
        source,
        phase: Math.abs(at - previous.sunset) <= TWILIGHT_MS ? 'sunset' : 'day',
        body: 'sun',
        progress: progress({
          at,
          start: previous.sunrise,
          end: previous.sunset,
        }),
      }
    }

    const start = previous.kind === 'cycle' ? previous.sunset : sunset - DAY_MS

    return {
      ...base,
      phase: 'night',
      body: 'moon',
      progress: progress({
        at,
        start,
        end: sunrise,
      }),
    }
  }

  const next = daylight({
    date: local.date + DAY_MS,
    timeZone,
    coordinates,
  })
  const end = next.kind === 'cycle' ? next.sunrise : sunrise + DAY_MS

  return {
    ...base,
    phase: 'night',
    body: 'moon',
    progress: progress({
      at,
      start: sunset,
      end,
    }),
  }
}
