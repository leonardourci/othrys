import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { titanAgentFolder, titanDir } from '#store/home-migration.ts'
import type { TitanState } from '#store/model.ts'
import { withWriter } from '#store/writer.ts'
import { INSCRIBE_SKILL, TITAN_SKILLS } from '#setup/skill-names.ts'
import { replaceFile } from '#store/storage.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { memoryPath, titanMemoryFiles } from './files.ts'
import { MEMORY_CONTEXT_TOKENS, MEMORY_BYTES_PER_TOKEN } from './context.ts'

const CHECK_INTERVAL_MS = 86_400_000
const MEMORY_GROWTH_TOKENS = 250
const INSTRUCTION_GROWTH_BYTES = 2048

interface GrowthRecord {
  evaluatedAt?: string
  baselines: Record<string, number>
}

interface Surface {
  name: string
  path: string
  memory: boolean
}

const estimatedTokens = ({ bytes }: { bytes: number }) => Math.ceil(bytes / MEMORY_BYTES_PER_TOKEN)

const recordPath = ({ titanId }: { titanId: string }) => join(
  titanDir({ titanId }),
  'startup-growth.json',
)

function readRecord({ titanId }: { titanId: string }): GrowthRecord {
  try {
    return JSON.parse(readFileSync(
      recordPath({ titanId }),
      'utf8',
    )) as GrowthRecord
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { baselines: {} }
    }

    throw error
  }
}

const due = ({
  record,
  now,
}: {
  record: GrowthRecord
  now: number
}) => record.evaluatedAt === undefined || now - Date.parse(record.evaluatedAt) >= CHECK_INTERVAL_MS

function surfaces({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Surface[] {
  const memory = titanMemoryFiles({
    titanId,
    state,
  }).map(file => ({
    name: `memory/${file}`,
    path: memoryPath({ file }),
    memory: true,
  }))
  const instructionFiles = [
    'AGENTS.md',
    'CLAUDE.md',
    ...TITAN_SKILLS.map(skill => `.agents/skills/${skill}/SKILL.md`),
  ]
  const instructions = instructionFiles.map(file => ({
    name: `titans/${titanId}/agent/${file}`,
    path: join(
      titanAgentFolder({ titanId }),
      file,
    ),
    memory: false,
  }))

  return [
    ...memory,
    ...instructions,
  ]
}

const fileSize = ({ path }: { path: string }) => {
  const stat = statSync(
    path,
    { throwIfNoEntry: false },
  )

  return stat?.isFile() ? stat.size : undefined
}

export interface StartupMemory {
  tokens: number
  budget: number
  overBudget: boolean
  files: {
    file: string
    tokens: number
  }[]
}

export function startupMemory({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): StartupMemory {
  const memory = surfaces({
    titanId,
    state,
  }).filter(surface => surface.memory)

  return summarizeStartupMemory({ files: sizedSurfaces({ surfaces: memory }) })
}

function* sizedSurfaces({ surfaces }: { surfaces: Surface[] }) {
  for (const surface of surfaces) {
    const bytes = fileSize({ path: surface.path })

    if (bytes !== undefined) {
      yield {
        surface,
        bytes,
      }
    }
  }
}

function summarizeStartupMemory({
  files: measured,
}: {
  files: Iterable<{
    surface: Surface
    bytes: number
  }>
}): StartupMemory {
  let bytes = 0
  const files: StartupMemory['files'] = []

  for (const {
    surface,
    bytes: size,
  } of measured) {
    if (!surface.memory) {
      continue
    }

    bytes += size
    files.push({
      file: surface.name,
      tokens: estimatedTokens({ bytes: size }),
    })
  }

  const tokens = estimatedTokens({ bytes })

  return {
    tokens,
    budget: MEMORY_CONTEXT_TOKENS,
    overBudget: tokens > MEMORY_CONTEXT_TOKENS,
    files,
  }
}

function growthFinding({
  surface,
  bytes,
  baseline,
}: {
  surface: Surface
  bytes: number
  baseline: number
}): string | undefined {
  const grown = bytes - baseline

  if (surface.memory) {
    const tokens = estimatedTokens({ bytes: grown })

    return tokens >= MEMORY_GROWTH_TOKENS
      ? `${surface.name} grew ${tokens} estimated tokens (${grown} bytes) to ${bytes} bytes`
      : undefined
  }

  return grown >= INSTRUCTION_GROWTH_BYTES ? `${surface.name} grew ${grown} bytes to ${bytes} bytes` : undefined
}

export async function startupGrowthCheck({
  titanId,
  now = Date.now(),
  daily = false,
}: {
  titanId: string
  now?: number
  daily?: boolean
}): Promise<void> {
  if (daily && !due({
    record: readRecord({ titanId }),
    now,
  })) {
    return
  }

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const record = readRecord({ titanId })

      if (daily && !due({
        record,
        now,
      })) {
        return
      }

      const baselines = { ...record.baselines }
      const findings: string[] = []

      const measured = [
        ...sizedSurfaces({
          surfaces: surfaces({
            titanId,
            state: writer.state,
          }),
        }),
      ]

      for (const {
        surface,
        bytes,
      } of measured) {
        const baseline = baselines[surface.name]
        const finding = baseline === undefined ? undefined : growthFinding({
          surface,
          bytes,
          baseline,
        })

        if (finding) {
          findings.push(finding)
        }

        if (baseline === undefined || finding || bytes < baseline) {
          baselines[surface.name] = bytes
        }
      }

      const memory = summarizeStartupMemory({ files: measured })

      if (findings.length || memory.overBudget) {
        const total = `Startup memory totals ${memory.tokens} estimated tokens${memory.overBudget ? ', over' : ' within'} the ${memory.budget} token budget.`
        const decision = titanEvent({
          state: writer.state,
          cardId: TITAN_CARD,
          meta: {
            at: new Date(now).toISOString(),
            actor: 'othrys',
          },
          change: {
            type: 'titan.message',
            data: {
              action: 'send',
              titan: titanConfig({
                state: writer.state,
                id: titanId,
              }).titan.id,
              text: [
                'Startup growth check:',
                ...findings.map(finding => `- ${finding}`),
                total,
                `Curate memory and instructions with the ${INSCRIBE_SKILL} skill.`,
              ].join('\n'),
            },
          },
        })

        if ('event' in decision) {
          writer.append({ event: decision.event })
        }
      }

      replaceFile({
        path: recordPath({ titanId }),
        text: `${JSON.stringify({
          evaluatedAt: new Date(now).toISOString(),
          baselines,
        } satisfies GrowthRecord)}\n`,
      })
    },
  })
}
