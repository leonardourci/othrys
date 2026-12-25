import { readTaskEvents } from './saved-events.ts'
import { restoreTurns } from '#core/activity-log.ts'
import { titanThreadView } from '#titan/thread-view.ts'
import { wireThread } from '#titan/thread-wire.ts'
import { traces } from '#preferences/view.ts'
import { snapshotFromStateFilesSteps } from '#core/card-files.ts'
import { readSnapshot } from '#store/snapshot.ts'
import { cachedMemory } from '#store/file-memory.ts'
import { finishLoadingAsync, LOADING_YIELD_MS } from '#store/loading.ts'
import { titanIds, titanDir } from '#core/home-migration.ts'
import { NativePositions, nextNativePosition } from '#core/native-positions.ts'
import { assembleNative, nativeId, nativeReferences, type NativeState } from '#core/native-state.ts'
import { pageState } from '#core/page-state.ts'
import { summarize } from '#core/titan-summary.ts'
import { readDrafts } from '#titan/drafts/files.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { readThread } from '#titan/transcripts-read.ts'
import { wakeQueue } from '#titan/wake-queue.ts'
import { pageSettings, readSettings, effectiveView } from '#settings/store.ts'
import { withSettings } from '#settings/overlay.ts'
import { readSettingsFile } from '#settings/file.ts'
import { dispatchOf, pageDocument } from '#workers/page-dispatch.ts'
import { pageAccounts } from '#usage/usage.service.ts'
import type { TitanState } from '#core/model.ts'
import type { HomePage, StartingPage } from '#core/socket-state.ts'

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
    hotMachines: [],
    scopes: {},
  }
  const titans = new Map<string, SavedTitan>()
  const settings = readSettingsFile()

  function* read() {
    for (const id of titanIds()) {
      yield
      const dir = titanDir({ titanId: id })
      let snapshot = readSnapshot({ dir })
      let cached = snapshot && cachedMemory<NativeState, NativeState>({ snapshot })

      if (!cached) {
        snapshot = yield* snapshotFromStateFilesSteps({ dir })
        cached = snapshot && cachedMemory<NativeState, NativeState>({ snapshot })
      }

      if (!snapshot || !cached) {
        continue
      }

      const entries = [
        ...cached.content.titan.accepted.map(entry => ({
          ...entry,
          scope: id,
        })),
        ...Object.entries(cached.content.tasks).flatMap(([
          scope,
          value,
        ]) =>
          value.accepted.map(entry => ({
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
      ] of Object.entries(cached.content.tasks)) {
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
          value: cached.content.titan.value,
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
    yieldAfterMs: LOADING_YIELD_MS,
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
}: {
  saved: Awaited<ReturnType<typeof readSavedHome>>
  scope: string
  cards: string[]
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
    home: saved.home,
    threads: { [scope]: pages },
  }
}
