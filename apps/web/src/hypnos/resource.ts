import { useSyncExternalStore } from 'react'
import type { HomePage } from '#connection/socket-state.ts'
import type { HypnosPage, HypnosPageState } from '#hypnos/page.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveMemoryText } from '#web-memory/use-memory-text.ts'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'
import { installationScope } from '#web-shared/installation.ts'

type ShownPage = (HypnosPage & { preview?: 'active' | 'inactive' }) | Exclude<HypnosPageState, HypnosPage>

interface NightPatch {
  action: 'start' | 'end' | 'note' | 'wake' | 'rules'
  note?: string
  wakeDate?: string
  wakeTime?: string
  rules?: string
}

const routeKey = ({ titanId }: { titanId: string }) => `hypnos-titan:${titanId}`
const resources = new Map<string, ReturnType<typeof createResource>>()
const provisional = new Map<string, string>()
const routed = new Set<string>()
const ruleRevisions = new Map<string, string>()

function createResource({ scope }: { scope: string }) {
  return createSettingsResource<ShownPage, NightPatch>({
    scope,
    project: ({
      state,
      patch,
    }) => {
      if (!state?.available) {
        return state
      }

      if (patch.action === 'start' || patch.action === 'end') {
        return {
          ...state,
          preview: patch.action === 'start' ? 'active' : 'inactive',
        }
      }

      if (!state.night) {
        return state
      }

      const night = { ...state.night }

      if (patch.action === 'note') {
        night.note = patch.note ?? ''
      }

      if (patch.action === 'rules') {
        night.rules = patch.rules ?? ''
      }

      return {
        ...state,
        night,
        wakeDate: patch.wakeDate ?? state.wakeDate,
        wakeTime: patch.wakeTime ?? state.wakeTime,
      }
    },
    represented: ({
      state,
      patch,
    }) => {
      if (!state.available) {
        return false
      }

      if (patch.action === 'end') {
        return !state.night
      }

      if (patch.action === 'start') {
        return !!state.night
      }

      if (patch.action === 'note') {
        return state.night?.note === patch.note
      }

      if (patch.action === 'rules') {
        return state.night?.rules === patch.rules
      }

      return state.wakeDate === patch.wakeDate && state.wakeTime === patch.wakeTime
    },
    read: ({ receipt }) => typeof receipt.available === 'boolean' && typeof receipt.polis === 'string'
      ? receipt as unknown as HypnosPageState : undefined,
    newer: ({
      current,
      next,
    }) => {
      if (!current.available || !next.available) {
        return true
      }

      return current.epoch !== next.epoch || next.revision >= current.revision
    },
  })
}

function resourceFor({ key }: { key: string }) {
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
  const nextRoutes = new Set<string>()

  for (const [
    titanId,
    state,
  ] of Object.entries(home.hypnos ?? {})) {
    const workspace = installationScope({ resource: `hypnos:${state.polis}` })
    let key = workspace

    if (state.available && state.workspaceId) {
      key = installationScope({ resource: `hypnos-id:${state.workspaceId}` })
      const oldKey = provisional.get(workspace)

      if (oldKey && !resources.has(key)) {
        resources.set(
          key,
          resourceFor({ key: oldKey }),
        )
      }

      provisional.delete(workspace)
    } else {
      provisional.set(
        workspace,
        workspace,
      )
    }

    resourceFor({ key }).receive({ state })

    if (state.available && ruleRevisions.get(workspace) !== state.rulesRevision) {
      ruleRevisions.set(
        workspace,
        state.rulesRevision,
      )
      receiveMemoryText({
        file: state.rulesMemoryFile,
        text: state.rules,
      })
    }

    receiveValue({
      key: routeKey({ titanId }),
      value: key,
    })
    nextRoutes.add(titanId)
  }

  for (const titanId of routed) {
    if (!nextRoutes.has(titanId)) {
      receiveValue({
        key: routeKey({ titanId }),
        value: undefined,
      })
    }
  }

  routed.clear()
  nextRoutes.forEach(titanId => routed.add(titanId))
}

export function useHypnos({ titanId }: { titanId: string }) {
  const key = useReceivedValue<string>({ key: routeKey({ titanId }) })
  const resource = resourceFor({ key: key ?? installationScope({ resource: `hypnos-missing:${titanId}` }) })
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )

  return {
    resource,
    ...snapshot,
    supported: key !== undefined,
  }
}

type Resource = ReturnType<typeof createResource>
interface Attempt {
  id: string
  args: string[]
  patch: NightPatch
}
const attempts = new Map<Resource, Attempt[]>()

export async function changeNight({
  resource,
  command,
  args,
  patch,
  retry = false,
}: {
  resource: Resource
  command: Command
  args: string[]
  patch: NightPatch
  retry?: boolean
}) {
  const snapshot = resource.snapshot()
  const current = snapshot.confirmed
  const expectedNight = current?.available ? current.lastNight?.id ?? 'none' : 'none'
  const pending = (attempts.get(resource) ?? []).filter(attempt => snapshot.intents.some(intent =>
    intent.id === attempt.id && [
      'pending',
      'sending',
      'unknown',
    ].includes(intent.stage)))
  let attempt = retry ? pending.find(attempt => snapshot.intents.some(intent => intent.id === attempt.id && intent.stage === 'unknown')) : undefined

  if (!retry) {
    const id = crypto.randomUUID()
    attempt = {
      id,
      args: [
        ...args,
        '--expected-night',
        expectedNight,
        '--event-id',
        id,
      ],
      patch,
    }
    pending.push(attempt)
  }

  attempts.set(
    resource,
    pending,
  )

  if (!attempt) {
    return
  }

  await resource.write({
    id: attempt.id,
    command,
    name: 'hypnos',
    args: attempt.args,
    patch: attempt.patch,
    targets: [attempt.patch.action],
    serial: 'hypnos',
  })
}

export function refreshNight({
  resource,
  command,
}: {
  resource: Resource
  command: Command
}) {
  return resource.refresh({
    command,
    name: 'hypnos',
    args: [],
  })
}

export type { HypnosPage, NightPatch }
