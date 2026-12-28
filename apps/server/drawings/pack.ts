import { Worker } from 'node:worker_threads'
import { SOURCE_CONDITIONS } from '#app/source-conditions.ts'
import { TitanError } from '#store/errors.ts'

const WORKER = new URL(
  import.meta.url.endsWith('.ts') ? './pack-worker.ts' : './pack-worker.js',
  import.meta.url,
)
const PACK_TIMEOUT_MS = 120_000

export type PackAnswer = {
  html: string
  missing: string[]
} | {
  error: {
    message: string
    code: string
    field?: string
  }
}

async function packedPage({
  page,
  diagnostics,
}: {
  page: string
  diagnostics: boolean
}): Promise<{
  html: string
  missing: string[]
}> {
  return await new Promise((
    resolve,
    reject,
  ) => {
    const worker = new Worker(
      WORKER,
      {
        execArgv: SOURCE_CONDITIONS,
        workerData: {
          page,
          diagnostics,
        },
      },
    )
    let answer: PackAnswer | undefined
    let failure: Error | undefined
    const timer = setTimeout(
      () => {
        failure = new TitanError({
          message: `Packing the page did not finish: ${page}`,
          code: 'TIMEOUT',
          field: 'page',
        })
        worker.terminate().catch(reject)
      },
      PACK_TIMEOUT_MS,
    )
    worker.once(
      'message',
      (result: PackAnswer) => {
        answer = result
      },
    )
    worker.once(
      'error',
      (error: Error) => {
        failure = error
      },
    )
    worker.once(
      'exit',
      code => {
        clearTimeout(timer)

        if (failure) {
          reject(failure)

          return
        }

        if (!answer || code !== 0) {
          reject(new TitanError({
            message: `Page packer exited without a result (${code})`,
            code: 'UNKNOWN',
            field: 'page',
          }))

          return
        }

        if ('error' in answer) {
          reject(new TitanError(answer.error))

          return
        }

        resolve(answer)
      },
    )
  })
}

export async function packPage({ page }: { page: string }): Promise<string> {
  return (await packedPage({
    page,
    diagnostics: false,
  })).html
}

export async function packDrawingPage({ page }: { page: string }) {
  return await packedPage({
    page,
    diagnostics: true,
  })
}
