import { findProgram } from '#app/find-program.ts'
import type { Harness } from './dispatch-config.ts'

const FIRST_AGENTS: Harness[] = [
  'claude',
  'codex',
]

const signedOut = new Set<Harness>()

export const installedAgents = (): Harness[] =>
  FIRST_AGENTS.filter(command => findProgram({ command }))

// The agents a fresh installation starts with: those it can use, or those that only miss their sign-in, or both while it has neither.
export function agentsHere(): Harness[] {
  const installed = installedAgents()
  const signedIn = installed.filter(harness => !signedOut.has(harness))

  return [
    signedIn,
    installed,
    FIRST_AGENTS,
  ].find(agents => agents.length)!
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
