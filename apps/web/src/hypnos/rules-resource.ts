import { useEffect, useSyncExternalStore } from 'react'
import type { Command, Receipt } from '#web-connection/connection.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'
import { installationScope } from '#web-shared/installation.ts'
import { CommandFailure, type PendingIntent } from '#web-shared/pending-intents.ts'

interface RulesState {
  rules: string
  rulesError?: string
}

export type EditOutcome = 'saved' | CommandFailure['outcome']

const resources = new Map<string, ReturnType<typeof createRules>>()

function readRules({ receipt }: { receipt: Receipt }): RulesState | undefined {
  if (typeof receipt.rules !== 'string') {
    return
  }

  return {
    rules: receipt.rules,
    rulesError: typeof receipt.rulesError === 'string' ? receipt.rulesError : undefined,
  }
}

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
    }) => !state.rulesError && state.rules === patch.rules,
    read: readRules,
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

const savingRules = ({ intents }: { intents: PendingIntent<unknown>[] }) =>
  intents.some(intent => intent.stage !== 'confirmed' && intent.stage !== 'refused')

const unconfirmed = ({ intents }: { intents: PendingIntent<unknown>[] }) =>
  intents.some(intent => intent.stage === 'unknown')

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
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )
  const refresh = () => resource.refresh({
    command,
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
      command,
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
  }): Promise<EditOutcome> => {
    const current = resource.snapshot().view

    if (!current || current.rulesError) {
      return 'refused'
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

    const guarded: Command = ({ ...request }) => {
      if (unconfirmed({ intents: resource.snapshot().intents })) {
        return Promise.reject(new CommandFailure({
          code: 'UNCONFIRMED',
          message: 'Wait for the previous preference edit to be confirmed.',
        }))
      }

      return command(request)
    }

    guarded.retain = command.retain

    try {
      await resource.write({
        command: guarded,
        name: 'hypnos',
        args: [
          `--rules=${rules}`,
          `--expected-rules=${current.rules}`,
        ],
        patch: { rules },
        targets: ['rules'],
        serial: 'rules',
      })

      return 'saved'
    } catch (error) {
      if (!(error instanceof CommandFailure)) {
        throw error
      }

      await refresh()

      return error.outcome
    }
  }

  const verify = async ({
    reviewed,
    finish,
  }: {
    reviewed: string
    finish(): Promise<EditOutcome> | undefined
  }) => {
    if (resource.snapshot().view?.rules !== reviewed) {
      return false
    }

    const saving = finish()
    const expected = resource.snapshot().view?.rules

    if (saving && await saving !== 'saved') {
      return false
    }

    const receipt = await command({
      name: 'hypnos',
      args: [],
    })
    const saved = readRules({ receipt })

    if (!saved || saved.rulesError || saved.rules !== expected) {
      await refresh()

      return false
    }

    const current = resource.snapshot()

    return !savingRules(current) && current.confirmed?.rules === expected
  }

  const text = snapshot.view?.rules ?? ''

  return {
    loaded: !!snapshot.view,
    saving: savingRules(snapshot),
    verify,
    text,
    lines: preferenceLines({ text }),
    error: snapshot.error || snapshot.view?.rulesError,
    readOnly: !!snapshot.view?.rulesError || unconfirmed({ intents: snapshot.intents }),
    intents: snapshot.intents,
    edit,
  }
}
