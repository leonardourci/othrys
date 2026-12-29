import { useSyncExternalStore } from 'react'
import type { HomePage } from '#connection/socket-state.ts'
import type { HypnosPageState } from '#hypnos/page.ts'
import type { Command } from '#web-connection/connection.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'
import { installationScope } from '#web-shared/installation.ts'

interface ModePatch {
  enabled: boolean
  periodId: string
  at: string
}
const resources = new Map<string, ReturnType<typeof createResource>>()

function createResource({ scope }: { scope: string }) {
  return createSettingsResource<HypnosPageState, ModePatch>({
    scope,
    project: ({
      state,
      patch,
    }) => {
      if (!state?.available) {
        return state
      }

      if (!patch.enabled) {
        return {
          ...state,
          active: false,
        }
      }

      const period = state.active ? state.period : {
        id: patch.periodId,
        startedAt: patch.at,
      }

      return {
        ...state,
        active: true,
        period,
      }
    },
    represented: ({
      state,
      patch,
    }) => state.available && state.active === patch.enabled,
    read: ({ receipt }) => typeof receipt.available === 'boolean' && typeof receipt.epoch === 'string'
      ? receipt as unknown as HypnosPageState : undefined,
    newer: ({
      current,
      next,
    }) => current.epoch !== next.epoch || next.revision >= current.revision,
  })
}

function resourceFor() {
  const key = installationScope({ resource: 'hypnos' })
  let resource = resources.get(key)

  if (!resource) {
    resource = createResource({ scope: key })
    resources.set(
      key,
      resource,
    )
  }

  return resource
}

export function receiveHypnos({ home }: { home: Pick<HomePage, 'hypnos'> }) {
  if (home.hypnos) {
    resourceFor().receive({ state: home.hypnos })
  }
}

export function useHypnos() {
  const resource = resourceFor()

  return useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )
}

export async function changeHypnos({
  command,
  enabled,
}: {
  command: Command
  enabled: boolean
}) {
  const resource = resourceFor()
  const args = enabled ? ['--start'] : [
    '--end',
    '--event-id',
    crypto.randomUUID(),
  ]

  const guarded: Command = ({
    args,
    ...request
  }) => {
    const current = resource.snapshot().confirmed
    const expected = [...args]

    if (current?.available) {
      expected.push(
        '--expected-period',
        current.period?.id ?? 'none',
      )
    }

    return command({
      ...request,
      args: expected,
    })
  }

  guarded.retain = command.retain
  guarded.titanId = command.titanId

  const receipt = await resource.write({
    command: guarded,
    name: 'hypnos',
    args,
    patch: {
      enabled,
      periodId: crypto.randomUUID(),
      at: new Date().toISOString(),
    },
    targets: ['mode'],
    serial: 'hypnos',
  })
  const mode = receipt as unknown as HypnosPageState

  if (enabled || !mode.available || mode.active || !mode.period) {
    return
  }

  const current = resource.snapshot().view
  const stillOff = current?.available && !current.active
  const samePeriod = stillOff && current.period?.id === mode.period.id

  return samePeriod ? mode.period : undefined
}
