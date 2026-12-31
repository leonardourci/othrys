import { readTaskEvents } from './saved-events.ts'
import { restoreTurns } from '#store/activity-log.ts'
import { titanThreadView } from '#chat/thread-view.ts'
import { wireThread } from '#chat/thread-wire.ts'
import { traces } from '#preferences/view.ts'
import { readSavedMemorySteps } from '#tasks/card-files.ts'
import { finishLoadingAsync } from '#store/loading.ts'
import { titanIds, titanDir } from '#store/home-migration.ts'
import { NativePositions, nextNativePosition } from '#store/native-positions.ts'
import { assembleNative, nativeId, nativeReferences, type NativeState } from '#store/native-state.ts'
import { pageState } from '#connection/page-state.ts'
import { summarize } from '#connection/titan-summary.ts'
import { readDrafts } from '#chat/drafts/files.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { readThread } from '#chat/transcripts-read.ts'
import { wakeQueue } from '#titan/wake-queue.ts'
import { pageSettings, readSettings, effectiveView } from '#settings/store.ts'
import { withSettings } from '#settings/overlay.ts'
import { readSettingsFile } from '#settings/file.ts'
import { modelNames } from '#accounts/model-catalog.ts'
import { dispatchOf, pageDocument } from '#accounts/page-dispatch.ts'
import { pageAccounts } from '#accounts/usage.service.ts'
import type { TitanState } from '#store/model.ts'
import type { HomePage, StartingPage } from '#connection/socket-state.ts'

interface SavedTitan {
  state: TitanState
  ids: NativePositions
}

export async function readSavedHome(): Promise<{
  home: HomePage
  titans: Map<string, SavedTitan>
}> {
  const home: HomePage = {
    titans: [],
    settings: {
      settings: pageSettings(),
      revision: readSettings().revision,
    },
    upgrade: null,
    memory: [],
    accounts: pageAccounts(),
    dispatch: pageDocument(),
    modelNames: modelNames(),
    hotMachines: [],
    computer: {},
    scopes: {},
  }
  const titans = new Map<string, SavedTitan>()
  const settings = readSettingsFile()

  function* read() {
    for (const id of titanIds()) {
      yield
      const dir = titanDir({ titanId: id })
      const saved = yield* readSavedMemorySteps({ dir })

      if (!saved) {
        continue
      }

      const entries = [
        ...[...saved.titan.accepted.values()].map(entry => ({
          ...entry,
          scope: id,
        })),
        ...[...saved.tasks].flatMap(([
          scope,
          { accepted },
        ]) =>
          [...accepted.values()].map(entry => ({
            ...entry,
            scope,
          }))),
      ].sort((
        a,
        b,
      ) => a.at.localeCompare(b.at) || a.n - b.n || a.id.localeCompare(b.id))
      const positions = new NativePositions()
      let sequence = 0

      for (const entry of entries) {
        sequence = nextNativePosition({
          after: sequence,
          id: entry.id,
        })
        positions.set(
          nativeId({
            scope: entry.scope,
            id: entry.id,
          }),
          sequence,
        )
        yield
      }

      const tasks: [string, NativeState][] = []

      for (const [
        task,
        value,
      ] of saved.tasks) {
        tasks.push([
          task,
          nativeReferences({
            value: value.value,
            ids: positions,
            restore: true,
          }) as NativeState,
        ])
        yield
      }

      const assembled = assembleNative({
        positions,
        titan: nativeReferences({
          value: saved.titan.value,
          ids: positions,
          restore: true,
        }) as NativeState,
        tasks,
      })
      restoreTurns({
        state: assembled,
        entries: [],
        ids: positions,
      })
      const state = withSettings({
        state: assembled,
        titanId: id,
        read: settings,
      })
      titans.set(
        id,
        {
          state,
          ids: positions,
        },
      )
      home.titans.push(summarize({
        id,
        state,
        initial: null,
      }))
      home.scopes[id] = {
        drafts: readDrafts({ titanId: id }),
        dispatch: dispatchOf({ state }),
        queue: wakeQueue({
          state,
          reading: new Set(),
        }),
        state: pageState({
          state,
          interest: {
            cards: Object.keys(state.cards),
            hidden: false,
          },
        }),
      }
    }
  }

  await finishLoadingAsync({
    steps: read(),
  })

  return {
    home,
    titans,
  }
}

export function savedPage({
  saved,
  scope,
  cards,
  waitsFor,
}: {
  saved: Awaited<ReturnType<typeof readSavedHome>>
  scope: string
  cards: string[]
  waitsFor?: string
}): StartingPage {
  const titan = saved.titans.get(scope)
  const state = titan?.state
  const pages = []

  for (const id of [
    TITAN_CARD,
    ...cards,
  ]) {
    const card = state?.cards[state.keys[id] ?? id]

    if (titan && state && card) {
      const visibility = traces({
        view: effectiveView({ state }),
        card: card.id,
      })
      const page = readThread({
        titanId: scope,
        state,
        card,
        savedEvents: ({ ...selection }) => readTaskEvents({
          ...titan,
          selection,
        }),
      })
      const prepared = card.id === TITAN_CARD ? titanThreadView({
        state,
        page,
        ...visibility,
      }) : page
      pages.push(wireThread({
        page: prepared,
        ...visibility,
      }))
    }
  }

  return {
    starting: true,
    waitsFor,
    home: saved.home,
    threads: { [scope]: pages },
  }
}
