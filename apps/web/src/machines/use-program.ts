import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { failureText } from '#web-accounts/account-row.tsx'

type Step = 'install' | 'uninstall'

export function useProgram({
  command,
  changed,
}: {
  command: Command
  changed(): Promise<void>
}): {
  running?: Step
  problem?: string
  run({ step }: { step: Step }): Promise<void>
} {
  const [
    running,
    setRunning,
  ] = useState<Step>()
  const [
    problem,
    setProblem,
  ] = useState<string>()

  const run = async ({ step }: { step: Step }) => {
    setRunning(step)
    setProblem(undefined)

    try {
      await command({
        name: 'machine',
        args: [`--${step}`],
      })
      await changed()
    } catch (error) {
      setProblem(failureText({ error }))
    } finally {
      setRunning(undefined)
    }
  }

  return {
    running,
    problem,
    run,
  }
}
