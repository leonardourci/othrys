import { useEffect, useSyncExternalStore } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'
import { installationScope } from '#web-shared/installation.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'

interface RulesState {
  rules: string
  rulesError?: string
}

const resources = new Map<string, ReturnType<typeof createRules>>()

function createRules({ scope }: { scope: string }) {
  return createSettingsResource<RulesState, { rules: string }>({
    scope,
    project: ({
      state,
      patch,
    }) => state ? {
      ...state,
      rules: patch.rules,
    } : state,
    represented: ({
      state,
      patch,
    }) => state.rules === patch.rules,
    read: ({ receipt }) => typeof receipt.rules === 'string' ? {
      rules: receipt.rules,
      rulesError: typeof receipt.rulesError === 'string' ? receipt.rulesError : undefined,
    } : undefined,
  })
}

function rulesResource({ titanId }: { titanId: string }) {
  const scope = installationScope({ resource: `hypnos-rules:${titanId}` })
  let resource = resources.get(scope)

  if (!resource) {
    resource = createRules({ scope })
    resources.set(
      scope,
      resource,
    )
  }

  return resource
}

function preferenceLines({ text }: { text: string }): string[] {
  return [
    ...new Set(text.split('\n').map(line => line.trim())
      .filter(Boolean)),
  ]
}

export function useHypnosRules({
  titanId,
  command,
  connected,
  revision,
}: {
  titanId: string
  command: Command
  connected: boolean
  revision?: number
}) {
  const resource = rulesResource({ titanId })
  const requests = useStableActions({ actions: { command } })
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )
  const refresh = () => resource.refresh({
    command: requests.command,
    name: 'hypnos',
    args: [],
  })

  useEffect(
    () => {
      if (connected) {
        void refresh()
      }
    },
    [
      resource,
      requests,
      connected,
      revision,
    ],
  )

  const edit = async ({
    before,
    text,
  }: {
    before?: string
    text?: string
  }) => {
    const current = resource.snapshot().view

    if (!current || current.rulesError) {
      return
    }

    const lines = preferenceLines({ text: current.rules })
    const replacement = text?.trim()
    const next = lines.flatMap(rule => {
      if (rule !== before) {
        return [rule]
      }

      return replacement ? [replacement] : []
    })

    if (replacement && (before === undefined || !lines.includes(before))) {
      next.push(replacement)
    }

    const unique = [...new Set(next)]
    const rules = unique.length ? `${unique.join('\n')}\n` : ''

    const guarded: Command = ({
      name,
      args,
      ...request
    }) => {
      if (resource.snapshot().intents.some(intent => intent.stage === 'unknown')) {
        return Promise.reject(new CommandFailure({
          code: 'UNCONFIRMED',
          message: 'Wait for the previous preference edit to be confirmed.',
        }))
      }

      return requests.command({
        name,
        args,
        ...request,
      })
    }

    guarded.retain = command.retain
    guarded.titanId = command.titanId

    try {
      await resource.write({
        command: guarded,
        name: 'hypnos',
        args: [
          '--rules',
          rules,
          '--expected-rules',
          current.rules,
        ],
        patch: { rules },
        targets: ['rules'],
        serial: 'rules',
      })
    } catch (error) {
      await refresh()
      throw error
    }
  }

  return {
    loaded: !!snapshot.view,
    lines: preferenceLines({ text: snapshot.view?.rules ?? '' }),
    error: snapshot.error || snapshot.view?.rulesError,
    readOnly: !!snapshot.view?.rulesError || snapshot.intents.some(intent => intent.stage === 'unknown'),
    intents: snapshot.intents,
    edit,
  }
}
