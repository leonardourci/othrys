import { nightSubjectKey } from '#hypnos/subject-key.ts'
import type { nightCatchUp } from '#hypnos/catch-up.ts'
import type { HypnosPage } from '#hypnos/page.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { installationScope } from '#web-shared/installation.ts'

export type Morning = Awaited<ReturnType<typeof nightCatchUp>> & {
  coverage: Pick<HypnosPage, 'gaps' | 'observationCoverage' | 'lastObservedAt'>
}
export type MorningTask = Morning['tasks'][number]
export type MorningDecision = Morning['decisions'][number]

export function useMorning({
  nightId,
  connected,
  command,
}: {
  nightId: string
  connected: boolean
  command: Command
}) {
  return useCachedList<Morning>({
    key: installationScope({ resource: `hypnos-morning:${nightId}` }),
    connected,
    open: true,
    fetch: async () => {
      const receipt = await command({
        name: 'hypnos',
        args: [
          '--catch-up',
          '--night',
          nightId,
        ],
      })

      if (receipt.night !== nightId || !receipt.details || !Array.isArray(receipt.tasks)) {
        throw new Error('The saved night could not be read.')
      }

      return receipt as unknown as Morning
    },
  })
}

export function morningOpen({ morning }: { morning: Morning }) {
  const ids = new Set([
    ...morning.open,
    ...morning.stillRunning,
    ...morning.withoutWrapUp,
  ].map(nightSubjectKey))

  return morning.tasks.filter(row => !row.done && ids.has(nightSubjectKey(row)))
}

export function attentionText({ value }: { value: unknown }): string {
  if (typeof value === 'string') {
    return value
  }

  if (value !== null && typeof value === 'object' && 'text' in value && typeof value.text === 'string') {
    return value.text
  }

  return ''
}
