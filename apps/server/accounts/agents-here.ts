import { findProgram } from '#app/find-program.ts'
import { HARNESSES, PROVIDERS } from '#agents/providers.ts'
import type { Harness } from './dispatch-config.ts'

export const AGENT_PROGRAMS = HARNESSES.filter((harness): harness is Exclude<Harness, 'agent'> => harness !== 'agent')

const signedOut = new Set<Harness>()

export const installedAgents = (): Harness[] =>
  AGENT_PROGRAMS.filter(harness => findProgram({ command: PROVIDERS[harness].command }))

export const usableAgents = (): Harness[] =>
  installedAgents().filter(harness => !signedOut.has(harness))

export function rememberSignIn({
  harness,
  isSignedOut,
}: {
  harness: Harness
  isSignedOut: boolean
}): void {
  if (isSignedOut) {
    signedOut.add(harness)
  } else {
    signedOut.delete(harness)
  }
}
