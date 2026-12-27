import { findProgram } from '#app/find-program.ts'
import type { Harness } from './dispatch-config.ts'

const FIRST_AGENTS: Harness[] = [
  'claude',
  'codex',
]

const signedOut = new Set<Harness>()

export const installedAgents = (): Harness[] =>
  FIRST_AGENTS.filter(command => findProgram({ command }))

// The agents a home starts with until its owner saves a choice: the ones it can use come first.
export function agentsHere(): Harness[] {
  const installed = installedAgents()
  const usable = installed.filter(harness => !signedOut.has(harness))

  return [
    ...new Set([
      ...usable,
      ...installed,
      ...FIRST_AGENTS,
    ]),
  ]
}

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
