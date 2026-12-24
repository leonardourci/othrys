import type { HomePage } from '#core/socket-state.ts'
import type { LevelNow } from '#workers/dispatch.ts'
import type { PageDispatch, PageDispatchDocument } from '#workers/page-dispatch.ts'
import { canonical, mergePatch, type DispatchDocument } from '#workers/dispatch-check.ts'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'
import { installationScope } from '#web-shared/installation.ts'

const dispatchKey = ({ titanId }: { titanId: string }) => `dispatch:${titanId}`
const startsKey = ({ titanId }: { titanId: string }) => `dispatch-starts:${titanId}`
const ANY_TITAN = dispatchKey({ titanId: '' })

export function receiveDispatch({ home }: { home: Pick<HomePage, 'dispatch' | 'scopes'> }) {
  dispatchDocument().receive({ state: home.dispatch })
  const scopes = Object.entries(home.scopes)

  for (const [
    titanId,
    {
      dispatch,
      starts,
    },
  ] of scopes) {
    receiveValue({
      key: startsKey({ titanId }),
      value: starts,
    })
    receiveValue({
      key: dispatchKey({ titanId }),
      value: dispatch,
    })
  }

  if (scopes[0]) {
    receiveValue({
      key: ANY_TITAN,
      value: scopes[0][1].dispatch,
    })
  }
}

// A Titan the page is still creating has no dispatch yet and shows another Titan's.
export function useDispatch({ titanId = '' }: { titanId?: string }): PageDispatch | undefined {
  const own = useReceivedValue<PageDispatch>({ key: dispatchKey({ titanId }) })
  const any = useReceivedValue<PageDispatch>({ key: ANY_TITAN })

  return own ?? any
}

export const useStarts = ({ titanId = '' }: { titanId?: string }) =>
  useReceivedValue<LevelNow[]>({ key: startsKey({ titanId }) })

// The editable document as rule show prints it; a write is the merge patch rule apply takes.
type DispatchPatch = Record<string, unknown>

const documents = new Map<string, ReturnType<typeof createDocument>>()

function createDocument({ scope }: { scope: string }) {
  return createSettingsResource<PageDispatchDocument, DispatchPatch>({
    scope,
    project: ({
      state,
      patch,
    }) => state && {
      document: mergePatch({
        target: state.document,
        patch,
      }) as DispatchDocument,
      revision: state.revision + 1,
    },
    represented: ({
      state,
      patch,
    }) => canonical({
      value: mergePatch({
        target: state.document,
        patch,
      }),
    }) === canonical({ value: state.document }),
    read: ({ receipt }) => typeof receipt.revision === 'number' && 'document' in receipt ? {
      document: receipt.document as DispatchDocument,
      revision: receipt.revision,
    } : undefined,
    newer: ({
      current,
      next,
    }) => next.revision >= current.revision,
  })
}

export function dispatchDocument() {
  const scope = installationScope({ resource: 'dispatch-document' })
  let resource = documents.get(scope)

  if (!resource) {
    resource = createDocument({ scope })
    documents.set(
      scope,
      resource,
    )
  }

  return resource
}
