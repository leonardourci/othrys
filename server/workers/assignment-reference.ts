import { nativeHome } from '#core/native-home.ts'
import { TitanError } from '#store/errors.ts'

export function assignmentReference({
  titanId,
  generation,
}: {
  titanId: string
  generation: number
}): { native: string } {
  const native = nativeHome().references({ titan: titanId })
    .newestIdAt({ position: generation })

  if (native === undefined) {
    throw new TitanError({
      code: 'STALE_CLAIM',
      message: 'The inbox assignment has no durable record reference',
    })
  }

  return { native }
}

export function parseAssignmentReference({ encoded }: { encoded: string }): string {
  let reference: unknown

  try {
    reference = JSON.parse(encoded)
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }

  if (!reference || typeof reference !== 'object' || !('native' in reference)
    || typeof reference.native !== 'string' || Object.keys(reference).length !== 1) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: '--generation needs the native assignment reference from the notice or task record',
    })
  }

  return reference.native
}

export function assignmentGeneration({
  titanId,
  assignment,
}: {
  titanId: string
  assignment: string
}): number {
  const generation = nativeHome().references({ titan: titanId })
    .get(assignment)

  if (generation === undefined) {
    throw new TitanError({
      code: 'STALE_CLAIM',
      message: 'This assignment no longer belongs to the task’s inbox',
    })
  }

  return generation
}
