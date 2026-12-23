import type { EffectiveQuota } from '#usage/usage.service.ts'

// Higher means more quota to spare for the time left; undefined when quota-axi cannot tell.
export function spendPriority({ row }: { row: EffectiveQuota }): number | undefined {
  const score = row.selection?.status === 'known' ? row.selection.spendPriority : undefined

  return typeof score === 'number' && Number.isFinite(score) ? score : undefined
}
