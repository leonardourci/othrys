import { parentPort, workerData } from 'node:worker_threads'
import { TitanError } from '#store/errors.ts'
import { packPageContent } from './pack-page.ts'
import { missingFrom } from './missing.ts'
import type { PackAnswer } from './pack.ts'

const input: {
  page: string
  diagnostics: boolean
} = workerData

try {
  const html = await packPageContent({ page: input.page })
  const missing = input.diagnostics ? await missingFrom({
    html,
    page: input.page,
  }) : []
  parentPort?.postMessage({
    html,
    missing,
  } satisfies PackAnswer)
} catch (error) {
  parentPort?.postMessage({
    error: {
      message: error instanceof Error ? error.message : String(error),
      code: error instanceof TitanError ? error.code : 'VALIDATION_ERROR',
      field: 'page',
    },
  } satisfies PackAnswer)
}
