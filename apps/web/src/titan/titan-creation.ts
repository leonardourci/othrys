import { emptyTitan } from '#store/empty-titan.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import { moveTitanStorage } from '#web-chat/outbox.ts'
import { pendingTitan } from '#web-connection/pending-state.ts'
import { sharedSettings } from '#web-settings/shared-settings.ts'
import { SETTINGS_PATH } from '#web-settings/section-route.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { save, stored } from '#web-connection/connection-storage.ts'
import type { Creation, Scope, Request, TitanListResource } from '#web-connection/connection-model.ts'
import type { Receipt } from '#web-connection/connection.ts'

export function createTitanCreation({
  connection,
  scopes,
  requests,
  creations,
  titans,
  namespace,
  creationKey,
  selectedKey,
  scopeFor,
  selection,
  publish,
  subscribe,
  command,
}: {
  connection: {
    selected: string
    listed: boolean
  }
  scopes: Map<string, Scope>
  requests: Map<string, Request>
  creations: Map<string, Creation>
  titans: TitanListResource
  namespace: string
  creationKey: string
  selectedKey: string
  scopeFor({ id }: { id: string }): Scope
  selection(): Scope
  publish(): void
  subscribe({ scope }: { scope: Scope }): void
  command({
    scope,
    name,
    args,
    creation,
  }: {
    scope: Scope
    name: string
    args: string[]
    creation?: string
  }): Promise<Receipt>
}) {
  const saveCreations = () => save({
    key: creationKey,
    value: [...creations.values()],
  })

  const promote = ({
    scope,
    canonical,
  }: {
    scope: Scope
    canonical: TitanSummary
  }) => {
    if (scope.id === canonical.id) {
      return
    }

    const chosen = connection.selected === scope.id
    const previousId = scope.id
    const previousIdentity = scope.identity
    scopes.delete(scope.id)
    scope.id = canonical.id
    scope.command.titanId = canonical.id
    scope.identity = canonical.identity ?? canonical.id
    moveTitanStorage({
      storage: sessionStorage,
      from: previousIdentity,
      to: scope.identity,
    })
    moveTitanStorage({
      storage: localStorage,
      from: previousId,
      to: canonical.id,
    })
    scope.resource = pendingTitan({
      scope: `${namespace}/titan/${canonical.id}/`,
      confirmed: emptyTitan(),
    })
    scopes.set(
      canonical.id,
      scope,
    )
    creations.delete(scope.creation!.attempt)
    saveCreations()

    if (chosen) {
      connection.selected = canonical.id
      save({
        key: selectedKey,
        value: null,
      })
      history.replaceState(
        null,
        '',
        `/titan/${canonical.id}/`,
      )
    }

    titans.accept({
      id: scope.creation!.attempt,
      complete: true,
    })
    subscribe({ scope })
  }

  const selectAnother = ({ rows }: { rows: TitanSummary[] }) => {
    const hidden = sharedSettings().snapshot().view?.settings.hiddenTitans ?? []
    const next = rows.find(({ id }) => !hidden.includes(id)) ?? rows[0]

    if (!next) {
      return
    }

    connection.selected = next.id

    if (!SETTINGS_PATH.test(location.pathname)) {
      history.replaceState(
        null,
        '',
        `/titan/${next.id}/`,
      )
    }

    subscribe({ scope: selection() })
  }

  const updateTitans = ({ rows }: { rows: TitanSummary[] }) => {
    const isSelected = ({ id }: TitanSummary) => id === connection.selected
    const selectedGone = titans.snapshot().confirmed.some(isSelected) && !rows.some(isSelected)
    connection.listed = true
    titans.confirm({ state: rows })

    if (selectedGone) {
      selectAnother({ rows })
    }

    for (const scope of [...scopes.values()]) {
      if (!scope.creation || !scope.id.startsWith('pending-')) {
        continue
      }

      const canonical = rows.find(titan => titan.creationAttempt === scope.creation!.attempt)

      if (!canonical) {
        continue
      }

      promote({
        scope,
        canonical,
      })

      for (const request of requests.values()) {
        if (request.creation === scope.creation.attempt) {
          clearTimeout(request.timer)
          requests.delete(request.id)
          request.resolve({
            receipt: {
              creation: {
                titanId: canonical.id,
                attempt: scope.creation.attempt,
                status: 'saved',
                mount: 'pending',
              },
              titans: rows,
            },
          })
        }
      }
    }
  }

  const attemptCreation = async ({
    creation,
    choose,
    push = false,
    restoring = false,
  }: {
    creation: Creation
    choose: boolean
    push?: boolean
    restoring?: boolean
  }) => {
    const id = `pending-${creation.attempt}`
    const scope = scopeFor({ id })
    scope.creation = creation
    scope.viewKey = id
    scope.failed = false
    scope.error = ''
    const refusal = restoring ? creation.refusal : undefined

    if (!restoring) {
      delete creation.refusal
    }

    creations.set(
      creation.attempt,
      creation,
    )
    saveCreations()
    const previous = titans.snapshot().intents.find(intent => intent.id === creation.attempt)

    if (previous && [
      'refused',
      'unknown',
    ].includes(previous.stage)) {
      titans.retry({ id: creation.attempt })
    } else if (!previous) {
      titans.enqueue({
        id: creation.attempt,
        targets: [id],
        patch: {
          id,
          name: creation.name,
          icon: creation.icon,
          // Created now, so it sorts last until the server's summary arrives.
          order: Date.now(),
          titan: 'Titan',
          projects: [],
          creationAttempt: creation.attempt,
        },
        delivery: 'idempotent',
      })
    }

    if (restoring) {
      titans.unknown({
        id: creation.attempt,
        error: new CommandFailure({
          message: 'Checking the saved creation attempt.',
          code: 'UNCONFIRMED',
          outcome: 'unknown',
        }),
      })
    }

    if (choose) {
      connection.selected = id
      save({
        key: selectedKey,
        value: creation.attempt,
      })

      if (push) {
        history.pushState(
          null,
          '',
          location.href,
        )
      }
    }

    if (refusal) {
      scope.failed = true
      scope.error = refusal.message
      titans.refuse({
        id: creation.attempt,
        error: new CommandFailure(refusal),
      })
      publish()

      return
    }

    publish()

    const args = [
      'create',
      creation.name,
      creation.attempt,
    ]

    const limits = [
      creation.icon ?? '',
      (creation.folders ?? []).join(','),
      (creation.accounts ?? []).join(','),
    ]

    if (limits.some(Boolean)) {
      args.push(...limits)
    }

    try {
      const receipt = await command({
        scope: scopeFor({ id: creation.from }),
        name: 'titans',
        args,
        creation: creation.attempt,
      })
      const outcome = receipt.creation as { titanId: string }
      const canonical = (receipt.titans as TitanSummary[])
        .find(titan => titan.id === outcome.titanId)!
      promote({
        scope,
        canonical,
      })
      publish()
    } catch (error) {
      scope.failed = true
      scope.error = error instanceof Error ? error.message : String(error)

      if (error instanceof CommandFailure && error.outcome === 'refused') {
        creation.refusal = {
          message: error.message,
          code: error.code,
        }
        saveCreations()
      }

      for (const request of requests.values()) {
        if (request.scope === scope) {
          requests.delete(request.id)
          clearTimeout(request.timer)
          request.reject({ error: error instanceof Error ? error : new Error(String(error)) })
        }
      }

      publish()
      throw error
    }
  }

  const create = ({
    name,
    icon,
    folders,
    accounts,
  }: {
    name: string
    icon: string
    folders?: string[]
    accounts?: string[]
  }) => attemptCreation({
    creation: {
      attempt: crypto.randomUUID(),
      from: selection().id,
      name,
      icon,
      folders,
      accounts,
    },
    choose: true,
    push: true,
  })
  let restoredCreations = false

  const restoreCreations = () => {
    if (restoredCreations) {
      return
    }

    restoredCreations = true
    const chosen = stored<string | null>({
      key: selectedKey,
      fallback: null,
    })
    const saved = stored<Creation[]>({
      key: creationKey,
      fallback: [],
    })

    if (!Array.isArray(saved)) {
      return
    }

    for (const creation of saved) {
      if (!creation || typeof creation.attempt !== 'string' || !/^[a-z0-9-]{1,128}$/i.test(creation.attempt)
        || typeof creation.from !== 'string' || !/^[a-z0-9._-]+$/.test(creation.from) || typeof creation.name !== 'string' || (creation.refusal !== undefined
          && (typeof creation.refusal.message !== 'string' || typeof creation.refusal.code !== 'string'))) {
        continue
      }

      void attemptCreation({
        creation,
        choose: chosen === creation.attempt,
        restoring: true,
      }).catch(() => {})
    }
  }

  return {
    saveCreations,
    promote,
    updateTitans,
    attemptCreation,
    create,
    restoreCreations,
  }
}
