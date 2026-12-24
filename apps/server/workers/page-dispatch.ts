import type { TitanState } from '#core/model.ts'
import { background } from '#core/background.ts'
import { polisFor, type PolisLimit } from '#poleis/poleis.service.ts'
import { TitanError } from '#store/errors.ts'
import { accountsVersion } from '#usage/usage.service.ts'
import { dispatchRevision, proposalStatus, type ProposalStatus } from './dispatch-apply.ts'
import type { DispatchDocument } from './dispatch-check.ts'
import { effectiveDispatch, lockedDocument, type EffectiveDispatch } from './dispatch-config.ts'
import { levelsNow, type LevelNow } from './dispatch.ts'
import { storedOffers } from './model-catalog.ts'
import { titanDispatch } from './titan-dispatch.ts'
import { TITAN_CARD } from '#titan/identity.ts'

export interface PageDispatchDocument {
  document: DispatchDocument
  revision: number
}

export interface PageDispatch {
  effective?: EffectiveDispatch
  error?: string
  revision: number
  proposals: ProposalStatus[]
}

export interface TitanDispatchPage {
  dispatch: PageDispatch
  // What each level starts on now, apart from the dispatch that every card reads.
  starts?: LevelNow[]
}

let shownDocument: PageDispatchDocument | undefined

// The revision is read first: a document newer than its revision only makes a save ask again.
export function pageDocument(): PageDispatchDocument {
  const revision = dispatchRevision()

  if (shownDocument?.revision !== revision) {
    shownDocument = {
      document: lockedDocument(),
      revision,
    }
  }

  return shownDocument
}

const versionNow = () => `${dispatchRevision()} ${accountsVersion()}`

const levels = new Map<string, Promise<LevelNow[]>>()
let levelsVersion = ''

function levelsOf({ limit }: { limit: PolisLimit }): Promise<LevelNow[]> {
  const version = versionNow()

  if (levelsVersion !== version) {
    levels.clear()
    levelsVersion = version
  }

  const key = JSON.stringify(limit)
  const found = levels.get(key) ?? levelsNow({
    config: effectiveDispatch(),
    limit,
    offers: storedOffers(),
  })
  levels.set(
    key,
    found,
  )

  return found
}

export function dispatchOf({ state }: { state: TitanState }): PageDispatch {
  const revision = dispatchRevision()

  try {
    return {
      effective: titanDispatch({ state }),
      revision,
      proposals: proposalStatus({ state }),
    }
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    return {
      error: error.message,
      revision,
      proposals: [],
    }
  }
}

// One Titan's dispatch as its page shows it, from the last account readings; it never reads an account.
export function createPageDispatch({
  titanId,
  changed,
}: {
  titanId: string
  changed(): void
}) {
  let shown: {
    version: string
    proposals: TitanState['dispatchProposals']
    dispatch: PageDispatch
  } | undefined
  let starts: LevelNow[] | undefined

  const readStarts = async () => {
    const version = versionNow()
    const found = await levelsOf({ limit: polisFor({ titanId }) })

    if (version === versionNow()) {
      starts = found
      changed()
    }
  }

  return ({ state }: { state: TitanState }): TitanDispatchPage => {
    const version = `${versionNow()} ${state.cards[TITAN_CARD]?.agent?.account ?? ''}`

    if (shown?.version !== version) {
      shown = {
        version,
        proposals: state.dispatchProposals,
        dispatch: dispatchOf({ state }),
      }

      if (shown.dispatch.effective) {
        background({
          name: 'dispatch levels',
          run: readStarts,
        })
      }
    } else if (shown.proposals !== state.dispatchProposals) {
      shown = {
        ...shown,
        proposals: state.dispatchProposals,
        dispatch: dispatchOf({ state }),
      }
    }

    return {
      dispatch: shown.dispatch,
      starts,
    }
  }
}
