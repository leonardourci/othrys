import { z } from 'zod'

const nightSchema = z.object({
  id: z.uuid(),
  folder: z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{4}--[0-9a-f-]+$/),
  workspaceId: z.uuid(),
  order: z.number().int()
    .positive(),
  startedAt: z.iso.datetime(),
  wakeAt: z.iso.datetime(),
  timeZone: z.string(),
  titanId: z.string(),
  actor: z.string(),
  rules: z.string(),
  note: z.string(),
  instructionVersion: z.number().int()
    .positive(),
  endedAt: z.iso.datetime().optional(),
  endReason: z.string().optional(),
})

const eventBase = z.object({
  v: z.literal(1),
  id: z.string().min(1),
  at: z.iso.datetime(),
  recipients: z.array(z.string()).default([]),
})

export const nightEventSchema = z.discriminatedUnion(
  'type',
  [
    eventBase.extend({
      type: z.literal('started'),
      night: nightSchema,
    }),
    eventBase.extend({
      type: z.literal('ended'),
      reason: z.string(),
      titanId: z.string(),
      actor: z.string(),
    }),
    eventBase.extend({
      type: z.literal('instructions'),
      rules: z.string(),
      note: z.string(),
    }),
    eventBase.extend({
      type: z.literal('wake-changed'),
      wakeAt: z.iso.datetime(),
      actor: z.string(),
      titanId: z.string(),
    }),
    eventBase.extend({
      type: z.literal('coalesced'),
      action: z.enum([
        'start',
        'end',
      ]),
      actor: z.string(),
      titanId: z.string(),
    }),
    eventBase.extend({
      type: z.literal('notice-queued'),
      transition: z.string(),
      titanId: z.string(),
    }),
  ],
)

export type Night = z.infer<typeof nightSchema>
export type NightEvent = z.infer<typeof nightEventSchema>
export interface SavedNight {
  night: Night
  events: NightEvent[]
}
