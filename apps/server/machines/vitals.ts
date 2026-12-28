import { TitanError } from '#store/errors.ts'
import { TAILNET_NAME, type Disk, type HistoryPoint, type MachineHistory, type MachineReading, type Space } from './model.ts'

const ANSWER_MS = 3_000
const HISTORY_MS = 10_000
const REFUSAL_LENGTH = 200

type Fields = Record<string, unknown>

const fieldsOf = ({ value }: { value: unknown }): Fields =>
  typeof value === 'object' && value !== null ? value as Fields : {}

const numberOf = ({ value }: { value: unknown }): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const textOf = ({ value }: { value: unknown }): string | null => typeof value === 'string' ? value : null

const unreachable = ({
  address,
  cause,
}: {
  address: string
  cause?: unknown
}) => new TitanError({
  message: `othrys-vitals does not answer at ${address}`,
  code: 'MACHINE_UNREACHABLE',
  help: ['Check that the machine is on and that othrys-vitals runs there'],
  cause,
})

const tooOld = ({ missing }: { missing: string }) => new TitanError({
  message: `othrys-vitals on this machine is too old to show ${missing}`,
  code: 'VITALS_TOO_OLD',
  help: ['Install the newest othrys-vitals there'],
})

interface Question {
  address: string
  path: string
  send?: {
    method: 'PUT' | 'POST'
    body: object
  }
  timeoutMs?: number
}

async function askAt({
  address,
  path,
  send,
  timeoutMs = ANSWER_MS,
}: Question): Promise<Fields> {
  let response: Response
  let answer: unknown

  try {
    response = await fetch(
      new URL(
        path,
        address,
      ),
      {
        ...(send ? {
          method: send.method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(send.body),
        } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      },
    )
    answer = await response.json()
  } catch (error) {
    throw unreachable({
      address,
      cause: error,
    })
  }

  const fields = fieldsOf({ value: answer })

  if (response.ok) {
    return fields
  }

  const refusal = textOf({ value: fields.error })

  if (refusal === null) {
    throw unreachable({ address })
  }

  if (response.status === 404) {
    throw tooOld({ missing: 'this' })
  }

  throw new TitanError({
    message: refusal.slice(
      0,
      REFUSAL_LENGTH,
    ),
    code: 'VALIDATION_ERROR',
  })
}

const answersAt = new Map<string, string>()

function otherSchemeOnTailscale({ address }: { address: string }): string | undefined {
  const url = new URL(address)

  if (!url.hostname.endsWith(TAILNET_NAME)) {
    return undefined
  }

  url.protocol = url.protocol === 'https:' ? 'http:' : 'https:'

  return url.origin
}

const saidNothing = ({ error }: { error: unknown }) => error instanceof TitanError
  && error.code === 'MACHINE_UNREACHABLE' && (error.cause as Error | undefined)?.name !== 'TimeoutError'

async function ask({
  address,
  ...question
}: Question): Promise<Fields> {
  const last = answersAt.get(address) ?? address

  try {
    return await askAt({
      address: last,
      ...question,
    })
  } catch (error) {
    const other = otherSchemeOnTailscale({ address: last })

    if (!other || !saidNothing({ error })) {
      throw error
    }

    const answer = await askAt({
      address: other,
      ...question,
    }).catch(() => {
      throw error
    })
    answersAt.set(
      address,
      other,
    )

    return answer
  }
}

function spaceOf({ value }: { value: unknown }): Space | null {
  const fields = fieldsOf({ value })
  const totalBytes = numberOf({ value: fields.totalBytes })
  const usedBytes = numberOf({ value: fields.usedBytes })

  return totalBytes === null || usedBytes === null ? null : {
    totalBytes,
    usedBytes,
  }
}

function diskOf({ value }: { value: unknown }): Disk | null {
  const space = spaceOf({ value })

  return space && {
    ...space,
    nearlyFullSince: textOf({ value: fieldsOf({ value }).nearlyFullSince }),
  }
}

function batteryOf({ value }: { value: unknown }): MachineReading['battery'] {
  const fields = fieldsOf({ value })
  const percent = numberOf({ value: fields.percent })
  const validPercent = percent !== null && percent >= 0 && percent <= 100

  return validPercent && typeof fields.pluggedIn === 'boolean' ? {
    percent,
    pluggedIn: fields.pluggedIn,
  } : null
}

const HEAT_STATES = [
  'normal',
  'warm',
  'hot',
] as const

export async function askNow({ address }: { address: string }): Promise<MachineReading> {
  const answer = await ask({
    address,
    path: '/v1/now',
  })
  const cores = fieldsOf({ value: answer.cores })
  const heat = fieldsOf({ value: answer.heat })
  const version = textOf({ value: answer.version })
  const at = textOf({ value: answer.at })
  const total = numberOf({ value: cores.total })
  const inUse = numberOf({ value: cores.inUse })

  if (version === null || at === null || total === null || inUse === null) {
    throw unreachable({ address })
  }

  return {
    version,
    at,
    name: textOf({ value: answer.name }),
    computer: textOf({ value: answer.computer }),
    system: textOf({ value: answer.system }),
    cores: {
      total,
      inUse,
      unit: cores.unit === 'threads' ? 'threads' : 'cores',
    },
    heat: {
      celsius: numberOf({ value: heat.celsius }),
      limitCelsius: numberOf({ value: heat.limitCelsius }),
      state: HEAT_STATES.find(state => state === heat.state) ?? null,
      hotSince: textOf({ value: heat.hotSince }),
    },
    memory: spaceOf({ value: answer.memory }),
    disk: diskOf({ value: answer.disk }),
    battery: batteryOf({ value: answer.battery }),
  }
}

function pointOf({ value }: { value: unknown }): HistoryPoint | undefined {
  const point = fieldsOf({ value })
  const cores = fieldsOf({ value: point.cores })
  const heat = fieldsOf({ value: point.heat })
  const at = textOf({ value: point.at })
  const minutes = numberOf({ value: point.minutes })
  const total = numberOf({ value: cores.total })
  const inUse = numberOf({ value: cores.inUse })

  if (at === null || minutes === null || total === null || inUse === null) {
    return undefined
  }

  return {
    at,
    minutes,
    cores: {
      total,
      inUse,
      most: numberOf({ value: cores.most }) ?? inUse,
    },
    heat: {
      celsius: numberOf({ value: heat.celsius }),
      mostCelsius: numberOf({ value: heat.mostCelsius }),
      hotMinutes: numberOf({ value: heat.hotMinutes }),
    },
    memory: spaceOf({ value: point.memory }),
  }
}

export async function askHistory({
  address,
  from,
  to,
  points,
}: {
  address: string
  from: string
  to?: string
  points: number
}): Promise<MachineHistory> {
  const query = new URLSearchParams({
    from,
    ...(to === undefined ? {} : { to }),
    points: String(points),
  })
  const answer = await ask({
    address,
    path: `/v1/history?${query}`,
    timeoutMs: HISTORY_MS,
  })

  const start = textOf({ value: answer.from })
  const end = textOf({ value: answer.to })

  if (!Array.isArray(answer.points) || start === null || end === null) {
    throw tooOld({ missing: 'its history' })
  }

  const hottest = fieldsOf({ value: answer.hottest })
  const hottestAt = textOf({ value: hottest.at })
  const celsius = numberOf({ value: hottest.celsius })
  const hot = fieldsOf({ value: answer.hot })

  return {
    from: start,
    to: end,
    points: answer.points.map(value => pointOf({ value })).filter(point => point !== undefined),
    hottest: hottestAt === null || celsius === null ? null : {
      at: hottestAt,
      celsius,
    },
    hot: {
      times: numberOf({ value: hot.times }) ?? 0,
      minutes: numberOf({ value: hot.minutes }) ?? 0,
      first: textOf({ value: hot.first }),
    },
    since: textOf({ value: answer.since }),
  }
}

export interface MachineRun {
  id: string | null
  name: string
  ref: string | null
  from: number
  to: number
  ended: boolean
}

export async function askRuns({
  address,
  from,
  to,
}: {
  address: string
  from: string
  to: string
}): Promise<MachineRun[]> {
  const query = new URLSearchParams({
    from,
    to,
  })
  const { runs } = await ask({
    address,
    path: `/v1/runs?${query}`,
    timeoutMs: HISTORY_MS,
  })

  if (!Array.isArray(runs)) {
    throw tooOld({ missing: 'what ran' })
  }

  return runs.flatMap(value => {
    const run = fieldsOf({ value })
    const name = textOf({ value: run.name })
    const start = Date.parse(textOf({ value: run.start }) ?? '')
    const end = Date.parse(textOf({ value: run.end }) ?? to)

    return name === null || Number.isNaN(start) || Number.isNaN(end) ? [] : [
      {
        id: textOf({ value: run.id }),
        name,
        ref: textOf({ value: run.ref }),
        from: start,
        to: end,
        ended: run.state === 'ended',
      },
    ]
  })
}

export const tellRun = ({
  address,
  run,
}: {
  address: string
  run: {
    id: string
    name: string
    kind: string
    ref: string
    start: string
    end?: string
    pid?: number
  }
}) => ask({
  address,
  path: '/v1/runs',
  send: {
    method: 'POST',
    body: run,
  },
})

export async function saveName({
  address,
  name,
}: {
  address: string
  name: string
}): Promise<Pick<MachineReading, 'name' | 'computer'>> {
  const saved = await ask({
    address,
    path: '/v1/name',
    send: {
      method: 'PUT',
      body: { name: name.trim() || null },
    },
  })

  return {
    name: textOf({ value: saved.name }),
    computer: textOf({ value: saved.computer }),
  }
}
