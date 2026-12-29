import { z } from 'zod'

export const modeEventSchema = z.object({
  v: z.literal(1),
  id: z.string().min(1),
  at: z.iso.datetime(),
  actor: z.string(),
  titanId: z.string(),
  on: z.boolean(),
  periodId: z.uuid().nullable(),
})

export type ModeEvent = z.infer<typeof modeEventSchema>
export interface HypnosPeriod {
  id: string
  startedAt: string
  endedAt?: string
}

export type HypnosMode = {
  active: true
  period: HypnosPeriod
} | {
  active: false
  period: HypnosPeriod | null
}
