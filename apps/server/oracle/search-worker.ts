import { parentPort, workerData } from 'node:worker_threads'
import { TitanError } from '#store/errors.ts'
import type { SearchAnswer, SearchError, SearchWork } from './search-background.ts'
import { search } from './search.ts'

const input: SearchWork = workerData

const plainError = ({ error }: { error: unknown }): SearchError => ({
  message: error instanceof Error ? error.message : String(error),
  code: error instanceof TitanError ? error.code : 'UNKNOWN',
  help: error instanceof TitanError ? error.help : undefined,
})

try {
  const skipped: Extract<SearchAnswer, { result: unknown }>['skipped'] = []
  const result = search({
    ...input,
    skipLog: ({
      scope,
      error,
    }) => skipped.push({
      scope,
      error: plainError({ error }),
    }),
  })
  parentPort?.postMessage({
    result,
    skipped,
  } satisfies SearchAnswer)
} catch (error) {
  parentPort?.postMessage({ error: plainError({ error }) } satisfies SearchAnswer)
}
