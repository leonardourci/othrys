export const POLIS_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

// The polis of a Titan that names none.
export const DEFAULT_POLIS = 'shared'

export function ownerPolis({ state }: { state: { config?: { polis?: string } } }): string {
  return state.config?.polis ?? DEFAULT_POLIS
}
