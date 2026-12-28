import { useEffect, useRef, useState } from 'react'
import type { HomePage } from '#connection/socket-state.ts'
import { nightSubjectKey } from '#hypnos/subject-key.ts'
import type { nightCatchUp } from '#hypnos/catch-up.ts'
import type { HypnosPage } from '#hypnos/page.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useReceivedValue, useCachedList } from '#web-shared/cached-list.ts'
import { installationScope } from '#web-shared/installation.ts'

export type Morning = Awaited<ReturnType<typeof nightCatchUp>> & {
  coverage: Pick<HypnosPage, 'gaps' | 'observationCoverage' | 'lastObservedAt'>
}
export type MorningTask = Morning['tasks'][number]
export type MorningDecision = Morning['decisions'][number]

const changesKey = ({ workspace }: { workspace: string }) => installationScope({ resource: `hypnos-morning-changes:${workspace}` })

export function receiveMorningChanges({ home }: { home: Pick<HomePage, 'hypnos'> }) {
  for (const page of Object.values(home.hypnos ?? {})) {
    if (page.available) {
      receiveValue({
        key: changesKey({ workspace: page.polis }),
        value: `${page.epoch}:${page.revision}:${page.workRevision}`,
      })
    }
  }
}

export function useMorning({
  nightId,
  connected,
  command,
  workspace,
}: {
  workspace: string
  nightId: string
  connected: boolean
  command: Command
}) {
  const revision = useReceivedValue<string>({ key: changesKey({ workspace }) })
  const readRevision = useRef(revision)
  const [opening] = useState(() => crypto.randomUUID())
  const requested = useRef(false)
  const list = useCachedList<Morning & { opening: string }>({
    key: installationScope({ resource: `hypnos-morning:${nightId}` }),
    connected,
    // The list reads a night it has no copy of; the effect below reads a cached one again for this opening.
    open: false,
    fetch: async () => {
      requested.current = true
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

      return {
        ...receipt as unknown as Morning,
        opening,
      }
    },
  })
  useEffect(
    () => {
      if (!connected) {
        requested.current = false

        return
      }

      const outdated = !requested.current || readRevision.current !== revision

      if (list.value && !list.reloading && outdated) {
        requested.current = true
        readRevision.current = revision
        list.reload()
      }
    },
    [
      revision,
      list.value,
      list.reloading,
      connected,
    ],
  )

  return {
    ...list,
    fresh: list.value?.opening === opening,
  }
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
