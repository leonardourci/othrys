import { parentPort, workerData } from 'node:worker_threads'
import { TitanError } from '#store/errors.ts'
import type { SearchAnswer, SearchWork } from './search-background.ts'
import { search } from './search.ts'

const input: SearchWork = workerData

try {
  parentPort?.postMessage({
    result: search(input),
  } satisfies SearchAnswer)
} catch (error) {
  parentPort?.postMessage({
    error: {
      message: error instanceof Error ? error.message : String(error),
      code: error instanceof TitanError ? error.code : 'UNKNOWN',
      help: error instanceof TitanError ? error.help : undefined,
    },
  } satisfies SearchAnswer)
}
