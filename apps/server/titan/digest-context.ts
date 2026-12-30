import { open } from 'node:fs/promises'
import { readTranscriptRecord } from '#agents/transcripts.ts'
import type { AgentRef } from '#workers/model.ts'

const DIGEST_READ_BYTES = 64 * 1024

function digestRecord({ line }: { line: string }): {
  digest?: string
  compacted: boolean
} | undefined {
  let record: unknown

  try {
    record = JSON.parse(line)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }

  const parsed = readTranscriptRecord({ record })

  if (parsed.digest) {
    return {
      digest: parsed.digest,
      compacted: false,
    }
  }

  if (parsed.contextReset) {
    return { compacted: true }
  }

  return undefined
}

export async function lastDigest({ agent }: { agent?: AgentRef }): Promise<{
  digest?: string
  compacted: boolean
}> {
  if (!agent?.transcriptPath) {
    return { compacted: false }
  }

  let file: Awaited<ReturnType<typeof open>> | undefined

  try {
    file = await open(
      agent.transcriptPath,
      'r',
    )
    let position = (await file.stat()).size
    // The start of the line that continues into the block read last, in file order; each byte is scanned once.
    let partial: Buffer[] = []

    while (position > 0) {
      const size = Math.min(
        position,
        DIGEST_READ_BYTES,
      )
      position -= size
      const block = Buffer.alloc(size)
      await file.read(
        block,
        0,
        size,
        position,
      )
      let end = block.length

      for (let index = block.length - 1; index >= 0; index--) {
        if (block[index] !== 10) {
          continue
        }

        const recovered = digestRecord({
          line: Buffer.concat([
            block.subarray(
              index + 1,
              end,
            ),
            ...partial,
          ]).toString('utf8'),
        })
        partial = []

        if (recovered) {
          return recovered
        }

        end = index
      }

      partial.unshift(block.subarray(
        0,
        end,
      ))
    }

    return digestRecord({ line: Buffer.concat(partial).toString('utf8') }) ?? { compacted: false }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  } finally {
    await file?.close()
  }

  return { compacted: false }
}

export function createDigestContext({
  agent,
  initialDigest,
  render,
}: {
  agent?: AgentRef | (() => AgentRef | undefined)
  initialDigest?: string
  render({
    previousDigest,
    compacted,
    snapshot,
    text,
  }: {
    previousDigest?: string
    compacted: boolean
    snapshot?: boolean
    text?: string
  }): Promise<string>
}) {
  let loaded = initialDigest !== undefined
  let previousDigest = initialDigest
  let sessionAgent = typeof agent === 'function' ? undefined : agent

  return async ({
    compacted = false,
    snapshot,
    text,
  }: {
    compacted?: boolean
    snapshot?: boolean
    text?: string
  } = {}): Promise<string> => {
    if (!loaded && !compacted) {
      if (!sessionAgent && typeof agent === 'function') {
        sessionAgent = agent()
      }

      const recovered = await lastDigest({ agent: sessionAgent })
      previousDigest = recovered.digest
      compacted = recovered.compacted
    }

    if (snapshot) {
      if (compacted) {
        loaded = false
        previousDigest = undefined
      }

      return await render({
        previousDigest,
        compacted,
        snapshot: true,
        text,
      })
    }

    loaded = true

    if (compacted) {
      previousDigest = undefined
    }

    const rendered = await render({
      previousDigest,
      compacted,
      text,
    })
    previousDigest = rendered

    return rendered
  }
}
