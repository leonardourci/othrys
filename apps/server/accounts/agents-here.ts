import { findProgram } from '#app/find-program.ts'
import { HARNESSES } from '#agents/providers.ts'
import type { Harness } from './dispatch-config.ts'

// Every agent Othrys drives through a program of that name; commands the owner added have their own in settings.json.
export const AGENT_PROGRAMS = HARNESSES.filter(harness => harness !== 'agent')

const signedOut = new Set<Harness>()

export const installedAgents = (): Harness[] =>
  AGENT_PROGRAMS.filter(command => findProgram({ command }))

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
